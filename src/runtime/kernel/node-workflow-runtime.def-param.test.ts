// Runtime behaviour of typed def parameters (typed-records 7/11): a record
// argument re-materializes into a record binding inside the callee (field access
// reads it), a record widens to canonical JSON when passed to an untyped
// parameter, and the entry def parses each typed argument from outside text
// before any step — a bad argument fails the run, names the parameter, and runs
// no step.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

const REVIEW = 'type Review = { status: "approve" | "reject", changes: [string] }';

function newRuntime(jhBody: string[]): { runtime: NodeWorkflowRuntime; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "jaiph-def-param-rt-"));
  const jh = join(root, "m.jh");
  writeFileSync(jh, [REVIEW, ...jhBody, ""].join("\n"));
  const graph = buildRuntimeGraph(jh);
  const env: NodeJS.ProcessEnv = { ...process.env, JAIPH_TEST_MODE: "1", JAIPH_RUNS_DIR: join(root, ".jaiph", "runs") };
  const runtime = new NodeWorkflowRuntime(graph, { env, cwd: root, suppressLiveEvents: true });
  return { runtime, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function runRoot(jhBody: string[], args: string[]): Promise<{ status: number; returnValue: string }> {
  const { runtime, cleanup } = newRuntime(jhBody);
  try {
    const status = await runtime.runRoot("main", args);
    const file = join(runtime.getRunDir(), "return_value.txt");
    const returnValue = existsSync(file) ? readFileSync(file, "utf8") : "";
    return { status, returnValue };
  } finally {
    cleanup();
  }
}

test("a record argument is a record binding inside the callee (field access)", async () => {
  const r = await runRoot(
    [
      "def apply(r: Review): string {",
      '  return "${r.status}/${r.changes}"',
      "}",
      "export def main(r: Review): string {",
      "  return apply(r)",
      "}",
    ],
    ['{"status":"approve","changes":["a.ts"]}'],
  );
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, 'approve/["a.ts"]');
});

test("a record widens to canonical JSON for an untyped parameter", async () => {
  const r = await runRoot(
    [
      "def widen(s): string {",
      '  return "${s}"',
      "}",
      "export def main(r: Review): string {",
      "  return widen(r)",
      "}",
    ],
    ['{"status":"reject","changes":[]}'],
  );
  assert.equal(r.status, 0);
  // Canonical JSON: compact, declared key order, no whitespace.
  assert.equal(r.returnValue, '{"status":"reject","changes":[]}');
});

test("entry parse success binds the record and runs the body", async () => {
  const r = await runRoot(
    ["export def main(r: Review): string {", '  return "${r.status}"', "}"],
    ['{"status":"approve","changes":[]}'],
  );
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, "approve");
});

test("entry parse failure exits non-zero, names the parameter, runs no step", async () => {
  const { runtime, cleanup } = newRuntime([
    "export def main(r: Review): string {",
    '  return "${r.status}"',
    "}",
  ]);
  try {
    const status = await runtime.runRoot("main", ["nope"]);
    assert.equal(status, 1);
    // No step ran: the return file was never written.
    assert.equal(existsSync(join(runtime.getRunDir(), "return_value.txt")), false);
  } finally {
    cleanup();
  }
});

test("runNamedDef parses a typed entry argument and reports a bad one", async () => {
  const { runtime, cleanup } = newRuntime([
    "export def main(r: Review): string {",
    '  return "${r.status}"',
    "}",
  ]);
  try {
    const ok = await runtime.runNamedDef("main", ['{"status":"approve","changes":[]}']);
    assert.equal(ok.status, 0);
    const bad = await runtime.runNamedDef("main", ['{"status":"maybe","changes":[]}']);
    assert.equal(bad.status, 1);
    assert.match(bad.error ?? "", /argument "r":/);
  } finally {
    cleanup();
  }
});
