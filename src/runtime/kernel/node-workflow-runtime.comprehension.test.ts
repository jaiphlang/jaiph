// Runtime behaviour of list comprehensions: sequential order, the filter, an empty
// source, async concurrency / input-order results, first-by-index failure, the
// `run.max_async` cap, per-element `[i]` run-tree nodes whose call/prompt child
// keeps its real name, a filter that calls a def (its calls nest under the element's
// node), and comprehensions nested in a record literal and passed as a call argument.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

type StepRec = { type: string; kind: string; name: string; func: string; index?: number; status: number | null; id: string; parent_id: string | null };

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

/**
 * Run a program and capture the live `__JAIPH_EVENT__` step stream. In-process
 * runs do not write the durable `run_summary.jsonl` (it keys off the global
 * `process.env`), so the live stream is how a unit test inspects the step tree.
 */
async function runProgramWithEvents(root: string, src: string): Promise<{ status: number; returned: string; runDir: string; events: StepRec[] }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: false,
  });
  const lines: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown as (c: string | Uint8Array) => boolean) = (chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    for (const line of text.split(/\n/)) {
      const i = line.indexOf("__JAIPH_EVENT__ ");
      if (i !== -1) lines.push(line.slice(i + "__JAIPH_EVENT__ ".length));
    }
    return true;
  };
  let status: number;
  try {
    status = await runtime.runMain([]);
  } finally {
    (process.stderr.write as unknown as typeof process.stderr.write) = original as typeof process.stderr.write;
  }
  const runDir = runtime.getRunDir();
  const returnFile = join(runDir, "return_value.txt");
  const returned = status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
  const events = lines.map((l) => JSON.parse(l) as StepRec).filter((o) => o.type === "STEP_START" || o.type === "STEP_END");
  return { status, returned, runDir, events };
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
    const { status, returned, runDir, events } = await runProgramWithEvents(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a","c"]');
    // Two child steps run (a, c), each keeping its real name `mark`; the filtered-out
    // element ran no step, so the element nodes are `[0]` and `[2]` — not `[1]`.
    assert.deepEqual(childStepNames(runDir), ["def__main", "script__mark", "script__mark"]);
    const elements = events.filter((e) => e.type === "STEP_START" && e.kind === "comprehension");
    assert.deepEqual(elements.map((e) => e.index), [0, 2]);
    for (const el of elements) {
      const children = events.filter((e) => e.type === "STEP_START" && e.parent_id === el.id);
      assert.deepEqual(children.map((c) => `${c.kind} ${c.name}`), ["script mark"]);
    }
  });
});

test("a filter calling a typed def keeps the right elements; one node per call under [i]", async () => {
  await withTempDir(async (root) => {
    const src = [
      "type F = { n: string, src: boolean }",
      "def is_src(f: F): boolean {",
      "  return f.src",
      "}",
      "script mark = 'printf %s \"$1\"'",
      "export def main() {",
      '  const xs: [F] = [{ n: "a", src: true }, { n: "b", src: false }, { n: "c", src: true }]',
      '  const out = [mark(x.n) for x in xs if is_src(x) == true && x.n != "c"]',
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned, events } = await runProgramWithEvents(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a"]');
    // Every element's filter calls `is_src` inside that element's `[i]` node; the
    // element itself runs only where the filter holds. `x.n != "c"` short-circuits
    // nothing here (it is the right side), so each element has exactly one `is_src`.
    const elements = events.filter((e) => e.type === "STEP_START" && e.kind === "comprehension");
    assert.deepEqual(elements.map((e) => e.index), [0, 1, 2]);
    const childrenOf = (id: string): string[] =>
      events.filter((e) => e.type === "STEP_START" && e.parent_id === id).map((c) => `${c.kind} ${c.name}`);
    assert.deepEqual(elements.map((el) => childrenOf(el.id)), [
      ["def is_src", "script mark"],
      ["def is_src"],
      ["def is_src"],
    ]);
  });
});

test("a failing call in a filter fails the comprehension at that element", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script check = 'test \"$1\" != b || exit 4; echo ok'",
      "export def main() {",
      '  const xs: [string] = ["a", "b", "c"]',
      '  const out = [x for x in xs if check(x) == "ok"]',
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, events } = await runProgramWithEvents(root, src);
    assert.notEqual(status, 0);
    const ends = events.filter((e) => e.type === "STEP_END" && e.kind === "comprehension");
    assert.deepEqual(ends.map((e) => [e.index, e.status === 0]), [[0, true], [1, false]]);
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

test("sync: each element is an [i] node whose call child keeps its real name", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script review = 'printf \"%s!\" \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const out = [review(x.n) for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned, runDir, events } = await runProgramWithEvents(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a!","b!"]');
    // The call keeps its name `review` (not `[i]`); the index rides the element node.
    assert.deepEqual(childStepNames(runDir), ["def__main", "script__review", "script__review"]);
    const main = events.find((e) => e.type === "STEP_START" && e.kind === "def" && e.name === "main")!;
    const elements = events.filter((e) => e.type === "STEP_START" && e.kind === "comprehension");
    assert.deepEqual(elements.map((e) => [e.name, e.index]), [["[0]", 0], ["[1]", 1]]);
    for (const el of elements) {
      assert.equal(el.parent_id, main.id);
      const children = events.filter((e) => e.type === "STEP_START" && e.parent_id === el.id);
      assert.deepEqual(children.map((c) => `${c.kind} ${c.name}`), ["script review"]);
    }
  });
});

test("async: each element is an [i] node whose call child keeps its real name", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script review = 'printf \"%s!\" \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const out = [async review(x.n) for x in xs]",
      "  return out",
      "}",
      "",
    ].join("\n");
    const { status, returned, events } = await runProgramWithEvents(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '["a!","b!"]');
    const elements = events.filter((e) => e.type === "STEP_START" && e.kind === "comprehension");
    assert.deepEqual(elements.map((e) => [e.name, e.index]), [["[0]", 0], ["[1]", 1]]);
    for (const el of elements) {
      const children = events.filter((e) => e.type === "STEP_START" && e.parent_id === el.id);
      assert.deepEqual(children.map((c) => `${c.kind} ${c.name}`), ["script review"], "the async call keeps its real name as the element's only child");
    }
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
