// Runtime propagation of a typed def's returned record (typed-records 6/11): a
// `def name(): T` sets `returnRecord`, which flows to a caller's `const` binding
// (so `r.field` reads the parsed value) through a plain `return`, through `async`
// + resolve, and through a `catch` return. An entry def's typed return is written
// to return_value.txt as canonical JSON. An untyped def still returns a string.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

const REVIEW = 'type Review = { status: "approve" | "reject", note: string }';

function run(jhBody: string[], entry = "main", args: string[] = []): Promise<{ status: number; returnValue: string; dir: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-def-return-rt-"));
  const jh = join(root, "m.jh");
  writeFileSync(jh, [REVIEW, ...jhBody, ""].join("\n"));
  const graph = buildRuntimeGraph(jh);
  const env: NodeJS.ProcessEnv = { ...process.env, JAIPH_TEST_MODE: "1", JAIPH_RUNS_DIR: join(root, ".jaiph", "runs") };
  const runtime = new NodeWorkflowRuntime(graph, { env, cwd: root, suppressLiveEvents: true });
  return runtime.runRoot(entry, args).then((status) => {
    const file = join(runtime.getRunDir(), "return_value.txt");
    const returnValue = existsSync(file) ? readFileSync(file, "utf8") : "";
    rmSync(root, { recursive: true, force: true });
    return { status, returnValue, dir: runtime.getRunDir() };
  });
}

test("record propagates through return and a caller reads its fields", async () => {
  const r = await run([
    "def mk(): Review {",
    '  return { status: "approve", note: "ok" }',
    "}",
    "export def main() {",
    "  const r = mk()",
    '  return "${r.status}/${r.note}"',
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, "approve/ok");
});

test("record propagates through async + resolve", async () => {
  const r = await run([
    "def mk(): Review {",
    '  return { status: "approve", note: "ok" }',
    "}",
    "export def main() {",
    "  const h = async mk()",
    '  return "${h.status}"',
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, "approve");
});

test("record propagates through a catch return", async () => {
  const r = await run([
    "def f(): Review {",
    "  'exit 1'() catch (e) { return { status: \"reject\", note: \"caught\" } }",
    '  return { status: "approve", note: "ok" }',
    "}",
    "export def main() {",
    "  const r = f()",
    '  return "${r.status}:${r.note}"',
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, "reject:caught");
});

test("an entry def's typed return is canonical JSON in return_value.txt", async () => {
  const r = await run([
    "export def main(): Review {",
    '  return { status: "approve", note: "ok" }',
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, '{"status":"approve","note":"ok"}');
});

test("an untyped def returning a record binding widens to a string for the caller", async () => {
  // `relay` is untyped: its `return r` widens to canonical JSON. The caller binds
  // a string, so `${s}` reads the whole JSON and `s.status` would not resolve.
  const r = await run([
    "def mk(): Review {",
    '  return { status: "approve", note: "ok" }',
    "}",
    "def relay() {",
    "  const r = mk()",
    "  return r",
    "}",
    "export def main() {",
    "  const s = relay()",
    '  return "${s}"',
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returnValue, '{"status":"approve","note":"ok"}');
});
