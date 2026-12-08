import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of parameter defaults (`name: T = default`). An omitted
// trailing argument and an absent `T?` argument both bind the parameter's declared
// default (so absence never reaches the body); a present argument is used as is.
// A record default materialises so `r.field` reads it. Defaults apply at the call
// that binds the parameter, so absence flowing through two def calls takes the
// default at the innermost defaulted parameter.

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-paramdefault-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** Run a program's `main`, returning its exit status and canonical return value. */
async function runProgram(root: string, source: string, args: string[] = []): Promise<{ status: number; returned: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, source);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain(args);
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  return { status, returned };
}

const GREET = [
  'def greet(name: string = "world", punct: string = "!") {',
  '  return "hello ${name}${punct}"',
  "}",
];

test("an omitted argument binds the default; a present one is used; both trailing defaults omittable", async () => {
  await withTempDir(async (root) => {
    const src = [...GREET, "export def main() {", "  return greet()", "}", ""].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hello world!");
  });
  await withTempDir(async (root) => {
    const src = [...GREET, "export def main() {", '  return greet("Ann")', "}", ""].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hello Ann!");
  });
  await withTempDir(async (root) => {
    const src = [...GREET, "export def main() {", '  return greet("Ann", "?")', "}", ""].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hello Ann?");
  });
});

test("an absent T? argument falls back to the default; a present one is used", async () => {
  await withTempDir(async (root) => {
    const src = [...GREET, "export def main(who: string?) {", "  return greet(who)", "}", ""].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hello world!", "absent → default");
    assert.equal((await runProgram(root, src, ["Ada"])).returned, "hello Ada!", "present → value");
  });
});

test("a record default materialises so field access reads it", async () => {
  await withTempDir(async (root) => {
    const src = [
      "type Cfg = { owner: string }",
      'def show(cfg: Cfg = { owner: "none" }) {',
      '  return "owner=${cfg.owner}"',
      "}",
      "export def main() {",
      "  return show()",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, "owner=none");
  });
});

test("entry (jaiph run): an omitted argument takes the default, an explicit \"\" is a present empty string", async () => {
  const src = [
    'export def main(name: string = "world") {',
    '  return "hi[${name}]"',
    "}",
    "",
  ].join("\n");
  await withTempDir(async (root) => {
    assert.equal((await runProgram(root, src)).returned, "hi[world]", "omitted → default");
  });
  await withTempDir(async (root) => {
    assert.equal((await runProgram(root, src, [""])).returned, "hi[]", 'explicit "" → present empty string');
  });
});

test("absence through two def calls takes the default at the def that binds it", async () => {
  await withTempDir(async (root) => {
    const src = [
      ...GREET,
      "def middle(who: string?) {",
      "  return greet(who)",
      "}",
      "export def main(who: string?) {",
      "  return middle(who)",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hello world!", "absent through two calls → default");
    assert.equal((await runProgram(root, src, ["Zoe"])).returned, "hello Zoe!", "present through two calls");
  });
});
