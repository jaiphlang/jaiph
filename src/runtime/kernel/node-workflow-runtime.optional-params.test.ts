import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of optional parameters (`name: T?`, breaking). An optional
// argument that is absent passes its absence through a def call rather than
// collapsing to "" (rule 7), so a body that reads it with `??` sees the default;
// absence flows through two def calls; a record-typed optional parameter binds the
// record when present and is absent when omitted. The entry (`jaiph run`) rejects a
// missing required argument before any step runs and reads an explicit `""` as a
// present empty string for `string?` (rule 5).

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-optparam-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** Run a program's `main`, returning its exit status, canonical return value, and run log. */
async function runProgram(
  root: string,
  source: string,
  args: string[] = [],
): Promise<{ status: number; returned: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, source);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain(args);
  const runDir = runtime.getRunDir();
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runDir, "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  return { status, returned };
}

/**
 * Run `main` through the named-def entry (the `jaiph test` path), which surfaces a
 * before-steps argument error as a returned message (`jaiph run` renders the same
 * `missing argument "…"` to stderr; this path lets the test read it directly).
 */
async function runNamed(
  root: string,
  source: string,
  args: string[] = [],
): Promise<{ status: number; returnValue: string; error: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, source);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const r = await runtime.runNamedDef("main", args);
  return { status: r.status, returnValue: r.returnValue ?? "", error: r.error ?? "" };
}

test("optional parameter: absent at the call yields the default, present yields the value", async () => {
  await withTempDir(async (root) => {
    const src = [
      'def greet(name: string?) {',
      '  return "hello ${name ?? "world"}"',
      "}",
      "export def main(who: string?) {",
      "  return greet(who)",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hello world", "absent");
    // A string? argument is raw text on the command line (not JSON-decoded).
    assert.equal((await runProgram(root, src, ["Alice"])).returned, "hello Alice", "present");
  });
});

test("optional parameter: a trailing argument omitted at the call is absent", async () => {
  await withTempDir(async (root) => {
    const src = [
      'def greet(name: string?) {',
      '  return "hi ${name ?? "nobody"}"',
      "}",
      "export def main() {",
      "  return greet()",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, "hi nobody");
  });
});

test("optional parameter: present-empty string passes through as a present value", async () => {
  await withTempDir(async (root) => {
    const src = [
      'def greet(name: string?) {',
      '  return "[${name ?? "D"}]"',
      "}",
      "export def main(who: string?) {",
      "  return greet(who)",
      "}",
      "",
    ].join("\n");
    // An explicit empty string is a present empty string, so `??` keeps it (never the default).
    assert.equal((await runProgram(root, src, [""])).returned, "[]");
  });
});

test("optional parameter: absence passes through two def calls", async () => {
  await withTempDir(async (root) => {
    const src = [
      'def inner(name: string?) {',
      '  return "inner:${name ?? "D"}"',
      "}",
      "def outer(name: string?) {",
      "  return inner(name)",
      "}",
      "export def main(who: string?) {",
      "  return outer(who)",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, "inner:D", "absent through both");
    assert.equal((await runProgram(root, src, ["X"])).returned, "inner:X", "present through both");
  });
});

test("record-typed optional parameter: present binds the record, absent uses the default", async () => {
  await withTempDir(async (root) => {
    const src = [
      "type Review = { status: string }",
      "def take(r: Review?) {",
      '  const rr = r ?? { status: "none" }',
      "  return rr.status",
      "}",
      "export def main(r: Review?) {",
      "  return take(r)",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, "none", "absent");
    assert.equal((await runProgram(root, src, ['{"status":"ok"}'])).returned, "ok", "present");
  });
});

test("entry: a missing required argument fails before any step with the message", async () => {
  await withTempDir(async (root) => {
    const src = [
      "export def main(target, who: string?) {",
      '  return "${target}|${who ?? "d"}"',
      "}",
      "",
    ].join("\n");
    const missing = await runNamed(root, src);
    assert.notEqual(missing.status, 0);
    assert.match(missing.error, /missing argument "target"/);
    // A missing optional argument is absent; a present required one binds.
    assert.equal((await runNamed(root, src, ["repo"])).returnValue, "repo|d");
    // An explicit "" for the string? is a present empty string (rule 5).
    assert.equal((await runNamed(root, src, ["repo", ""])).returnValue, "repo|");
  });
});

test("entry: an explicit empty string for a record-typed optional is a parse error", async () => {
  await withTempDir(async (root) => {
    const src = [
      "type Review = { status: string }",
      "export def main(r: Review?) {",
      '  const rr = r ?? { status: "none" }',
      "  return rr.status",
      "}",
      "",
    ].join("\n");
    // For a record parameter `""` stays a JSON value and is a parse error (rule 5).
    const r = await runNamed(root, src, [""]);
    assert.notEqual(r.status, 0);
    assert.match(r.error, /argument "r"/);
  });
});
