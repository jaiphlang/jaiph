// Runtime behaviour of a `<path> ?? <default>` coalesce inside record / array
// literals and comprehension elements (optional values). A present source carries
// its stored value through; an absent one yields the default. Covered in a record
// field, an array element, and a comprehension row with one element's field absent.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

async function runProgram(root: string, src: string): Promise<{ status: number; returned: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const returnFile = join(runtime.getRunDir(), "return_value.txt");
  const returned = status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
  return { status, returned };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-lit-coalesce-rt-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** A typed-script program binding `r` from `json`, then returning `expr`. */
function prog(type: string, json: string, expr: string): string {
  return [
    `type T = ${type}`,
    "script load = '''",
    `  printf '%s' '${json}'`,
    "'''",
    "returns T",
    "export def main() {",
    "  const r = load()",
    `  return ${expr}`,
    "}",
    "",
  ].join("\n");
}

test("record field: absent yields the default, present the stored value", async () => {
  await withTempDir(async (root) => {
    const absent = await runProgram(root, prog("{ owner: string? }", "{}", '{ o: r.owner ?? "-" }'));
    assert.equal(absent.status, 0);
    assert.equal(absent.returned, '{"o":"-"}');
    const present = await runProgram(root, prog("{ owner: string? }", '{"owner":"x"}', '{ o: r.owner ?? "-" }'));
    assert.equal(present.returned, '{"o":"x"}');
  });
});

test("array element: absent yields the default, present the stored value", async () => {
  await withTempDir(async (root) => {
    const absent = await runProgram(root, prog("{ owner: string? }", "{}", '[r.owner ?? "-"]'));
    assert.equal(absent.returned, '["-"]');
    const present = await runProgram(root, prog("{ owner: string? }", '{"owner":"x"}', '[r.owner ?? "-"]'));
    assert.equal(present.returned, '["x"]');
  });
});

test("comprehension row: a field coalesce fills in an absent element's value", async () => {
  await withTempDir(async (root) => {
    const src = prog(
      "{ files: [{ p: string, owner: string? }] }",
      '{"files":[{"p":"a","owner":"x"},{"p":"b"}]}',
      '[{ p: f.p, o: f.owner ?? "-" } for f in r.files]',
    );
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '[{"p":"a","o":"x"},{"p":"b","o":"-"}]');
  });
});
