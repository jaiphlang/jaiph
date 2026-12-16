// Runtime behaviour of compound `if` conditions: `&&` / `||` short-circuit left to
// right (a call on the skipped side never runs and leaves no run-tree node), a call
// in a condition runs as a step with its real name, a failing call fails the `if`
// like a failing call statement, typed returns (boolean / number) compare by type,
// `!( … )` negates, and an absent `T?` return takes its `??` default.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

async function runProgram(root: string, src: string): Promise<{ status: number; returned: string; runDir: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const runDir = runtime.getRunDir();
  const returnFile = join(runDir, "return_value.txt");
  const returned = status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
  return { status, returned, runDir };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-cond-rt-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** The run's step artifacts by kind and real name (`def__main`, `script__mark`), in order. */
function childStepNames(runDir: string): string[] {
  return readdirSync(runDir)
    .filter((f) => /^\d{6}-.*\.out$/.test(f))
    .sort()
    .map((f) => f.replace(/^\d{6}-/, "").replace(/\.out$/, ""));
}

// `mark(path)` appends to a file (a visible side effect) and prints `yes`.
const MARK = "script mark = 'printf x >> \"$1\"; echo yes'";

function program(cond: string, extra: string[] = []): string {
  return [
    MARK,
    ...extra,
    "export def main(root) {",
    `  if ${cond} {`,
    '    return "then"',
    "  }",
    '  return "else"',
    "}",
    "",
  ].join("\n");
}

async function runWithRoot(root: string, src: string): Promise<{ status: number; returned: string; runDir: string }> {
  // The marker path is an absolute temp path; bake it in as the `root` default.
  return runProgram(root, src.replace("export def main(root) {", `export def main(root: string = "${root}") {`));
}

test("&&: a call on the right of a false left side never runs and leaves no node", async () => {
  await withTempDir(async (root) => {
    const { status, returned, runDir } = await runWithRoot(root, program('root == "nope" && mark("${root}/side") == "yes"'));
    assert.equal(status, 0);
    assert.equal(returned, "else");
    assert.equal(existsSync(join(root, "side")), false, "the short-circuited call must not run");
    assert.deepEqual(childStepNames(runDir), ["def__main"]);
  });
});

test("||: a call on the right of a true left side never runs and leaves no node", async () => {
  await withTempDir(async (root) => {
    const { status, returned, runDir } = await runWithRoot(root, program('root != "nope" || mark("${root}/side") == "yes"'));
    assert.equal(status, 0);
    assert.equal(returned, "then");
    assert.equal(existsSync(join(root, "side")), false, "the short-circuited call must not run");
    assert.deepEqual(childStepNames(runDir), ["def__main"]);
  });
});

test("a call that decides the result runs once, as a step with its real name", async () => {
  await withTempDir(async (root) => {
    const { status, returned, runDir } = await runWithRoot(root, program('root == "nope" || mark("${root}/side") == "yes"'));
    assert.equal(status, 0);
    assert.equal(returned, "then");
    assert.equal(readFileSync(join(root, "side"), "utf8"), "x");
    assert.deepEqual(childStepNames(runDir), ["def__main", "script__mark"]);
  });
});

test("evaluation is left to right: calls run in source order until decided", async () => {
  await withTempDir(async (root) => {
    const cond = '(mark("${root}/a") == "no" || mark("${root}/b") == "yes") && mark("${root}/c") == "yes"';
    const { status, returned } = await runWithRoot(root, program(cond));
    assert.equal(status, 0);
    assert.equal(returned, "then");
    for (const f of ["a", "b", "c"]) assert.equal(readFileSync(join(root, f), "utf8"), "x", f);
  });
});

test("a failing call in a condition fails the step, and neither branch runs", async () => {
  await withTempDir(async (root) => {
    const src = program('boom() == "x" || mark("${root}/side") == "yes"', ["script boom = 'echo bad >&2; exit 3'"]);
    const { status, runDir } = await runWithRoot(root, src);
    assert.notEqual(status, 0);
    assert.equal(existsSync(join(root, "side")), false);
    assert.deepEqual(childStepNames(runDir), ["def__main", "script__boom"]);
  });
});

test("typed calls compare by type: boolean, number (both sides), and !( … )", async () => {
  await withTempDir(async (root) => {
    const extra = [
      "type F = { ok: boolean, n: number }",
      "def is_ok(f: F): boolean {",
      "  return f.ok",
      "}",
      "def size(f: F): number {",
      "  return f.n",
      "}",
    ];
    const body = [
      "export def main() {",
      "  const a: F = { ok: true, n: 2 }",
      "  const b: F = { ok: false, n: 10 }",
      '  if is_ok(a) == true && !(is_ok(b) == true) && size(a) < size(b) && size(b) >= 10.0 {',
      '    return "yes"',
      "  }",
      '  return "no"',
      "}",
      "",
    ];
    const { status, returned, runDir } = await runProgram(root, [MARK, ...extra, ...body].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "yes");
    assert.deepEqual(childStepNames(runDir), ["def__main", "def__is_ok", "def__is_ok", "def__size", "def__size", "def__size"]);
  });
});

test("an absent `T?` call result takes its ?? default", async () => {
  await withTempDir(async (root) => {
    const src = [
      "type F = { name: string? }",
      "def pick(f: F): string? {",
      "  return f.name",
      "}",
      "export def main() {",
      "  const f: F = {}",
      '  if pick(f) ?? "none" == "none" {',
      '    return "defaulted"',
      "  }",
      '  return "present"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, "defaulted");
  });
});
