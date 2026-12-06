import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Entry-argument binding for `jaiph run` (breaking): a `string` / `string?` /
// string-enum parameter takes the raw command-line text, never JSON-decoded, so
// adding a type to a parameter never changes how it is quoted; `number`, `boolean`,
// records, and arrays still take one JSON value. A malformed JSON argument says what
// was expected instead of leaking the engine's parser text.

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-entry-args-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** Run `main` through the named-def entry so a before-steps argument error is readable. */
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

const STRING_MAIN = ['export def main(a: string) {', '  return "[${a}]"', "}", ""].join("\n");

test("string parameter: the argument is raw text, never JSON-decoded", async () => {
  await withTempDir(async (root) => {
    assert.equal((await runNamed(root, STRING_MAIN, ["hello"])).returnValue, "[hello]");
    // A JSON-quoted argument keeps its quotes verbatim — no decoding.
    assert.equal((await runNamed(root, STRING_MAIN, ['"hi"'])).returnValue, '["hi"]');
    // An explicit empty string is a present empty string.
    assert.equal((await runNamed(root, STRING_MAIN, [""])).returnValue, "[]");
  });
});

test("string? parameter: absent vs present empty vs present text", async () => {
  await withTempDir(async (root) => {
    const src = ['export def main(note: string?) {', '  return note ?? "ABSENT"', "}", ""].join("\n");
    assert.equal((await runNamed(root, src, [])).returnValue, "ABSENT", "omitted is absent");
    assert.equal((await runNamed(root, src, [""])).returnValue, "", "explicit empty is present");
    assert.equal((await runNamed(root, src, ["x"])).returnValue, "x", "raw text is present");
  });
});

test("string enum parameter: a member binds, a non-member names the allowed set", async () => {
  await withTempDir(async (root) => {
    const src = ['export def main(choice: "a" | "b") {', '  return "[${choice}]"', "}", ""].join("\n");
    assert.equal((await runNamed(root, src, ["a"])).returnValue, "[a]");
    const bad = await runNamed(root, src, ["c"]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.error, /argument "choice": must be one of "a" \| "b", got "c"/);
  });
});

test("number parameter: raw JSON number binds; malformed and wrong-typed are named errors", async () => {
  await withTempDir(async (root) => {
    const src = ['export def main(n: number) {', '  return "[${n}]"', "}", ""].join("\n");
    assert.equal((await runNamed(root, src, ["5"])).returnValue, "[5]", "a JSON number binds");
    // A malformed argument says what was expected, not the engine's parser text.
    const malformed = await runNamed(root, src, ["x"]);
    assert.notEqual(malformed.status, 0);
    assert.equal(malformed.error, 'argument "n": expected number, got "x"');
    assert.doesNotMatch(malformed.error, /not valid JSON|Unexpected token/);
    // A JSON string is valid JSON but the wrong type.
    const wrongType = await runNamed(root, src, ['"5"']);
    assert.notEqual(wrongType.status, 0);
    assert.match(wrongType.error, /argument "n": expected number, got string/);
  });
});

test("record parameter: one JSON value binds and field access reads it", async () => {
  await withTempDir(async (root) => {
    const src = [
      "type Point = { x: number, y: number }",
      "export def main(p: Point) {",
      '  return "${p.x},${p.y}"',
      "}",
      "",
    ].join("\n");
    assert.equal((await runNamed(root, src, ['{"x":1,"y":2}'])).returnValue, "1,2");
    // A plain word is not an object: the error names the parameter and the expectation.
    const bad = await runNamed(root, src, ["nope"]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.error, /argument "p": expected an object, got "nope"/);
  });
});
