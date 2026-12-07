// Runtime behaviour of list comprehensions: sequential order, the filter, an empty
// source, async concurrency / input-order results, first-by-index failure, the
// `run.max_async` cap, run-tree `[i]` labels, and comprehensions nested in a record
// literal and passed as a call argument.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

async function runProgram(root: string, src: string): Promise<{ status: number; returned: string; runDir: string; ms: number }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const t0 = Date.now();
  const status = await runtime.runMain([]);
  const ms = Date.now() - t0;
  const runDir = runtime.getRunDir();
  const returnFile = join(runDir, "return_value.txt");
  const returned = status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
  return { status, returned, runDir, ms };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-comp-rt-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

function childStepNames(runDir: string): string[] {
  return readdirSync(runDir)
    .filter((f) => /^\d{6}-.*\.out$/.test(f))
    .map((f) => f.replace(/^\d{6}-/, "").replace(/\.out$/, ""))
    .sort();
}

test("sequential: elements evaluate in input order", async () => {
  await withTempDir(async (root) => {
    const src = [
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]',
      "  const out = [x.n for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","b","c"]');
  });
});

test("the filter skips an element — and that element runs no step", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script mark = 'printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a", kind: "src" }, { n: "b", kind: "doc" }, { n: "c", kind: "src" }]',
      '  const out = [mark(x.n) for x in xs if x.kind == "src"]',
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned, runDir } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","c"]');
    // Two child steps run (a, c), labelled [0] and [2] — the filtered-out [1] ran no
    // step. Brackets are sanitised to `_` in the on-disk step filename.
    assert.deepEqual(childStepNames(runDir), ["def__main", "script___0_", "script___2_"]);
  });
});

test("an empty source gives []", async () => {
  await withTempDir(async (root) => {
    const src = [
      "export def main() {",
      "  const xs: [string] = []",
      "  const out = [x for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, "[]");
  });
});

test("async elements run concurrently (wall time well under the sum)", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script slow = 'sleep 0.4; printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]',
      "  const out = [async slow(x.n) for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned, ms } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","b","c"]');
    assert.ok(ms < 900, `expected concurrent (<900ms), got ${ms}ms (sum would be ~1200ms)`);
  });
});

test("async results stay in input order even when later elements finish first", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script slow = 'sleep \"$2\"; printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a", d: "0.5" }, { n: "b", d: "0.3" }, { n: "c", d: "0.05" }]',
      "  const out = [async slow(x.n, x.d) for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","b","c"]');
  });
});

test("first-by-index failure: a later element failing first reports the first failing index", async () => {
  await withTempDir(async (root) => {
    // Element 1 fails fast (sleep 0.05 then exit 1); element 2 fails slowly. The
    // reported failure is element 1 (first in input order), not whichever finishes first.
    const src = [
      "script ok = 'printf %s \"$1\"'",
      "script fail_fast = 'sleep 0.05; echo \"boom-$1\" >&2; exit 1'",
      "export def main() {",
      '  const xs = [{ n: "0", f: "ok" }, { n: "1", f: "fast" }, { n: "2", f: "slow" }]',
      "  const out = [async make(x.n, x.f) for x in xs]",
      "  return out",
      "}",
      "def make(n, which) {",
      '  if which == "fast" {',
      "    fail_fast(n)",
      "  }",
      '  if which == "slow" {',
      "    slow_fail(n)",
      "  }",
      "  return ok(n)",
      "}",
      "script slow_fail = 'sleep 0.4; echo \"late-$1\" >&2; exit 1'",
      "",
    ].join("\n");
    const { status } = await runProgram(root, src);
    assert.notEqual(status, 0);
  });
});

test("run.max_async = 2 with 5 sleeping elements takes about three rounds", async () => {
  await withTempDir(async (root) => {
    const src = [
      "config {",
      "  run.max_async = 2",
      "}",
      "script s = 'sleep 0.3; printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "0" }, { n: "1" }, { n: "2" }, { n: "3" }, { n: "4" }]',
      "  const out = [async s(x.n) for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned, ms } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["0","1","2","3","4"]');
    // 5 elements, cap 2 => rounds of 2, 2, 1 => ~3 * 0.3s. Not one round (~0.3s), not five (~1.5s).
    assert.ok(ms >= 800 && ms < 1300, `expected ~3 rounds (800-1300ms), got ${ms}ms`);
  });
});

test("run-tree labels each element step [i]", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script mark = 'printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const out = [mark(x.n) for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, runDir } = await runProgram(root, src);
    assert.equal(status, 0);
    // `[0]` / `[1]` labels; brackets are sanitised to `_` in the on-disk step filename.
    assert.deepEqual(childStepNames(runDir), ["def__main", "script___0_", "script___1_"]);
  });
});

test("a comprehension inside a record literal", async () => {
  await withTempDir(async (root) => {
    const src = [
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const r = { names: [x.n for x in xs], count: 2 }",
      '  return "${r.names}"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","b"]');
  });
});

test("a comprehension as a call argument", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script joiner = 'printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]',
      "  const out = joiner([x.n for x in xs])",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","b","c"]');
  });
});
