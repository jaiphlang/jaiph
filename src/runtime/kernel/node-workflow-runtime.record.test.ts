import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of record-typed captures (typed-records design, "Runtime
// representation"): deep field reads walk the stored, parsed value; `${r}` and a
// record passed to a script widen to canonical JSON; `const r2 = r` keeps the
// record; and no read re-parses JSON.

/** A fake agent (custom-command path) that writes `payload` to stdout and exits 0. */
function writeFakeAgent(agentPath: string, payload: string): void {
  writeFileSync(
    agentPath,
    ["#!/usr/bin/env bash", "set -u", "cat >/dev/null 2>&1 || true", `printf '%s' '${payload}'`, ""].join("\n"),
    { mode: 0o755 },
  );
}

const TYPES = [
  "type Owner = { name: string, note?: string }",
  "type Meta = { owner: Owner, count: number }",
  "type Review = { status: \"approve\" | \"reject\", meta: Meta }",
];

/** Run `main` from a program built from `TYPES` + `bodyLines`; the agent replies `payload`. */
async function runReview(
  root: string,
  bodyLines: string[],
  payload: string,
  extraDecls: string[] = [],
): Promise<{ status: number; returned: string; runtime: NodeWorkflowRuntime }> {
  const jh = join(root, "m.jh");
  writeFileSync(
    jh,
    [...TYPES, ...extraDecls, "export def main() {", '  const r = prompt "x" returns Review', ...bodyLines.map((l) => `  ${l}`), "}", ""].join("\n"),
  );
  const agent = join(root, "fake-agent");
  writeFakeAgent(agent, payload);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: {
      ...process.env,
      JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
      JAIPH_SCRIPTS: scriptsDir,
      JAIPH_AGENT_BACKEND: "cursor",
      JAIPH_AGENT_COMMAND: agent,
      JAIPH_WORKSPACE: root,
    },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const returnFile = join(runtime.getRunDir(), "return_value.txt");
  const returned = status === 0 ? readFileSync(returnFile, "utf8") : "";
  return { status, returned, runtime };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-record-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

// A reply whose key order and whitespace differ from the declared order, with an
// unknown key — the canonical form is distinct, so reads that walk the parsed
// value cannot be re-stringifications of this raw text.
const NONCANON = '{ "meta": { "count": 3, "owner": { "name": "Ada", "junk": 9 } }, "status": "approve", "extra": true }';
const CANON = '{"status":"approve","meta":{"owner":{"name":"Ada"},"count":3}}';

test("deep field read walks the stored record value", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runReview(root, ['return "${r.meta.owner.name}"'], NONCANON);
    assert.equal(status, 0);
    assert.equal(returned, "Ada");
  });
});

test("${r} widens to canonical JSON bytes (declared order, optionals and unknowns dropped)", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runReview(root, ['return "${r}"'], NONCANON);
    assert.equal(status, 0);
    assert.equal(returned, CANON);
  });
});

test("a record passed as a script argument arrives as canonical JSON", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runReview(
      root,
      ["const got = echo_arg(r)", 'return "${got}"'],
      NONCANON,
      ["script echo_arg = 'printf \"%s\" \"$1\"'"],
    );
    assert.equal(status, 0);
    assert.equal(returned, CANON);
  });
});

test("const r2 = r keeps the record, so r2.meta.owner.name reads", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runReview(
      root,
      ["const r2 = r", 'return "${r2.meta.owner.name}"'],
      NONCANON,
    );
    assert.equal(status, 0);
    assert.equal(returned, "Ada");
  });
});

test("a record field read is a scalar's text, not JSON", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runReview(root, ['return "${r.meta.count}"'], NONCANON);
    assert.equal(status, 0);
    assert.equal(returned, "3");
  });
});

test("field reads never re-parse the stored value: JSON.parse is never called on the canonical form", async () => {
  await withTempDir(async (root) => {
    const origParse = JSON.parse;
    const parsedArgs: string[] = [];
    (JSON as { parse: typeof JSON.parse }).parse = ((text: string, ...rest: unknown[]) => {
      if (typeof text === "string") parsedArgs.push(text);
      return (origParse as (t: string, ...r: unknown[]) => unknown)(text, ...rest);
    }) as typeof JSON.parse;
    try {
      // Read the same deep field several times; a correct runtime walks the stored
      // value on each read and never parses the canonical JSON string.
      const { status, returned } = await runReview(
        root,
        ['log "${r.meta.owner.name}"', 'log "${r.meta.count}"', 'log "${r}"', 'return "${r.meta.owner.name}"'],
        NONCANON,
      );
      assert.equal(status, 0);
      assert.equal(returned, "Ada");
      assert.ok(
        !parsedArgs.includes(CANON),
        `reads must not re-parse the record; JSON.parse saw the canonical form: ${CANON}`,
      );
    } finally {
      (JSON as { parse: typeof JSON.parse }).parse = origParse;
    }
  });
});
