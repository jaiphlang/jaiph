import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of a list-typed script (`script … returns [T]`): the trimmed
// stdout must be one JSON array whose items match T; a mismatch fails the call
// naming the item index; a valid list binds as a list value.

/** The failing step's error, propagated to the `main` def's `.err` capture. */
function mainErr(runDir: string): string {
  const name = readdirSync(runDir).find((f) => f.includes("def__main") && f.endsWith(".err"));
  return name ? readFileSync(join(runDir, name), "utf8") : "";
}

/** Build a program whose `load` script prints `json` and declares `returns`, then run `main`. */
async function run(
  json: string,
  returns: string,
  mainLines: string[],
): Promise<{ status: number; err: string; returned: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-script-returns-list-"));
  try {
    const jh = join(root, "m.jh");
    writeFileSync(
      jh,
      [
        "type R = { a: number }",
        "type Names = [string]",
        "script load = '''",
        `  printf '%s' '${json}'`,
        "'''",
        `returns ${returns}`,
        "def size(xs: [string]): string {",
        '  const n = \'echo "$1" | tr -cd , | wc -c | tr -d " "\'(xs)',
        '  return "${n}"',
        "}",
        "export def main() {",
        ...mainLines.map((l) => `  ${l}`),
        "}",
        "",
      ].join("\n"),
    );
    const { scriptsDir } = buildScripts(jh, root);
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain([]);
    const runDir = runtime.getRunDir();
    const returned = status === 0 ? readFileSync(join(runDir, "return_value.txt"), "utf8") : "";
    return { status, err: mainErr(runDir), returned };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('returns [string] with stdout ["a","b"] binds a list of length 2', async () => {
  const lines = ["const xs = load()", "for x in xs {", '  log "${x}"', "}", "return xs"];
  const r = await run('["a","b"]', "[string]", lines);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.returned, '["a","b"]');
  const counted = await run('["a","b"]', "[string]", ["const xs = load()", "const n = size(xs)", 'return "${n}"']);
  assert.equal(counted.status, 0, counted.err);
  // One comma between two items: the def received the whole list, not its text.
  assert.equal(counted.returned, "1");
});

test('returns [string] with stdout ["a", 1] fails naming [1]', async () => {
  const r = await run('["a", 1]', "[string]", ["const xs = load()", "return xs"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /script "load" returns \[string\]: \[1\] expected string, got number/);
});

test('returns [R] with stdout {"a":1} fails (an object is not a list)', async () => {
  const r = await run('{"a":1}', "[R]", ["const xs = load()", "return xs"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /script "load" returns \[R\]: root expected an array, got object/);
});

test("returns [R] checks each record item, naming the item path", async () => {
  const ok = await run('[{"a":1,"x":0},{"a":2}]', "[R]", ["const xs = load()", "return xs"]);
  assert.equal(ok.status, 0, ok.err);
  assert.equal(ok.returned, '[{"a":1},{"a":2}]');
  const bad = await run('[{"a":1},{"a":"two"}]', "[R]", ["const xs = load()", "return xs"]);
  assert.equal(bad.status, 1);
  assert.match(bad.err, /script "load" returns \[R\]: \[1\]\.a expected number, got string/);
});

test("returns Names (a named list type) checks against the list", async () => {
  const ok = await run('["a"]', "Names", ["const xs = load()", "return xs"]);
  assert.equal(ok.status, 0, ok.err);
  assert.equal(ok.returned, '["a"]');
  const bad = await run("[true]", "Names", ["const xs = load()", "return xs"]);
  assert.equal(bad.status, 1);
  assert.match(bad.err, /script "load" returns Names: \[0\] expected string, got boolean/);
});
