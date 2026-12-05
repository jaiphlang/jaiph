// `for` over arrays (typed-records 10/11): a statically-array source binds each
// element in order, with the element's static type. A record / array element is
// a record binding (deep field access, nested `for`); a scalar / enum element
// reads as its text. An empty array runs zero iterations, a typed `Handle<[T]>`
// source is resolved first, and a plain string source keeps line iteration.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

/** Run a workflow and return its status plus the ordered `log` messages from the journal. */
async function runLogs(
  jhLines: string[],
  entry = "main",
  args: string[] = [],
): Promise<{ status: number; logs: string[] }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-for-arrays-"));
  try {
    const jh = join(root, "m.jh");
    writeFileSync(jh, [...jhLines, ""].join("\n"));
    const graph = buildRuntimeGraph(jh);
    const env: NodeJS.ProcessEnv = { ...process.env, JAIPH_TEST_MODE: "1", JAIPH_RUNS_DIR: join(root, ".jaiph", "runs") };
    const runtime = new NodeWorkflowRuntime(graph, { env, cwd: root, suppressLiveEvents: true });
    const prev = process.env.JAIPH_RUN_SUMMARY_FILE;
    process.env.JAIPH_RUN_SUMMARY_FILE = runtime.getSummaryFile();
    try {
      const status = await runtime.runRoot(entry, args);
      const logs = readFileSync(runtime.getSummaryFile(), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { type?: string; message?: string })
        .filter((e) => e.type === "LOG")
        .map((e) => e.message ?? "");
      return { status, logs };
    } finally {
      if (prev === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
      else process.env.JAIPH_RUN_SUMMARY_FILE = prev;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CHANGE = "type Change = { path: string, note: string }";

test("for over a typed def's array result preserves order and reads a field per element", async () => {
  const r = await runLogs([
    CHANGE,
    "def changes(): [Change] {",
    '  return [{ path: "a", note: "x" }, { path: "b", note: "y" }, { path: "c", note: "z" }]',
    "}",
    "export def main() {",
    "  const cs = changes()",
    "  for c in cs {",
    '    log "${c.path}"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["a", "b", "c"]);
});

test("for over a dotted array field iterates the elements", async () => {
  const r = await runLogs([
    CHANGE,
    "type Review = { status: string, changes: [Change] }",
    "def review(): Review {",
    '  return { status: "ok", changes: [{ path: "a", note: "x" }, { path: "b", note: "y" }] }',
    "}",
    "export def main() {",
    "  const r = review()",
    "  for c in r.changes {",
    '    log "${c.note}"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["x", "y"]);
});

test("for over an array-of-scalars literal reads each element as text", async () => {
  const r = await runLogs([
    "export def main() {",
    '  const xs = ["x", "y", "z"]',
    "  for v in xs {",
    '    log "${v}"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["x", "y", "z"]);
});

test("for over an empty array runs zero iterations", async () => {
  const r = await runLogs([
    CHANGE,
    "def changes(): [Change] {",
    "  return []",
    "}",
    "export def main() {",
    "  const cs = changes()",
    "  for c in cs {",
    '    log "${c.path}"',
    "  }",
    '  log "done"',
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["done"]);
});

test("nested for over [[string]] from a typed entry param", async () => {
  const r = await runLogs(
    [
      "export def main(m: [[string]]) {",
      "  for row in m {",
      "    for cell in row {",
      '      log "${cell}"',
      "    }",
      "  }",
      "}",
    ],
    "main",
    ['[["a", "b"], ["c"]]'],
  );
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["a", "b", "c"]);
});

test("for over an enum-array element keeps its enum type for an if literal check", async () => {
  const r = await runLogs([
    'type Verdicts = ["approve" | "reject"]',
    "def mk(): Verdicts {",
    '  return ["approve", "reject", "approve"]',
    "}",
    "export def main() {",
    "  const vs = mk()",
    "  for v in vs {",
    '    if v == "approve" {',
    '      log "yes"',
    "    } else {",
    '      log "no"',
    "    }",
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["yes", "no", "yes"]);
});

test("for over a typed async handle resolves it and iterates the array", async () => {
  const r = await runLogs([
    CHANGE,
    "def changes(): [Change] {",
    '  return [{ path: "a", note: "x" }, { path: "b", note: "y" }]',
    "}",
    "export def main() {",
    "  const h = async changes()",
    "  for c in h {",
    '    log "${c.path}"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["a", "b"]);
});

test("for over a plain string variable still iterates its lines", async () => {
  const r = await runLogs(
    [
      "export def main(items) {",
      "  for line in items {",
      '    log "item ${line}"',
      "  }",
      "}",
    ],
    "main",
    ["a\nb\nc"],
  );
  assert.equal(r.status, 0);
  assert.deepEqual(r.logs, ["item a", "item b", "item c"]);
});
