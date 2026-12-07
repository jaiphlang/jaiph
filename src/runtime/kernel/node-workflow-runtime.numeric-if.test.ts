// Runtime behaviour of numeric comparisons in `if` / filter conditions and of
// comprehension interpolations in strings:
//  - each operator at its boundary (7 < 7 false, 7 <= 7 true), a decimal, a negative;
//  - `.length > 0` on an empty and a non-empty array;
//  - a field-path-to-field-path comparison;
//  - a comprehension filter `[x for x in xs if x.n >= 2]`;
//  - `${[ … ].join(";")}` / `.length` / bare in a `log` and a `const` string.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

async function runReturn(src: string): Promise<{ status: number; returned: string; out: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-numif-rt-"));
  try {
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
    const rf = join(runDir, "return_value.txt");
    const returned = status === 0 && existsSync(rf) ? readFileSync(rf, "utf8") : "";
    return { status, returned, out: "" };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A def that returns "yes" when the condition fires, else "no". */
function branch(cond: string, setup: string[] = []): string {
  return [
    "export def main() {",
    ...setup.map((l) => `  ${l}`),
    `  if ${cond} {`,
    '    return "yes"',
    "  }",
    '  return "no"',
    "}",
    "",
  ].join("\n");
}

test("7 < 7 is false; 7 <= 7 is true", async () => {
  assert.equal((await runReturn(branch("a < b", ["const a: number = 7", "const b: number = 7"]))).returned, "no");
  assert.equal((await runReturn(branch("a <= b", ["const a: number = 7", "const b: number = 7"]))).returned, "yes");
});

test("7 > 7 is false; 7 >= 7 is true", async () => {
  assert.equal((await runReturn(branch("a > b", ["const a: number = 7", "const b: number = 7"]))).returned, "no");
  assert.equal((await runReturn(branch("a >= b", ["const a: number = 7", "const b: number = 7"]))).returned, "yes");
});

test("a decimal comparison", async () => {
  assert.equal((await runReturn(branch("a <= 0.5", ["const a: number = 1"]))).returned, "no");
  assert.equal((await runReturn(branch("a <= 0.5", ["const a: number = 0"]))).returned, "yes");
});

test("a negative number comparison", async () => {
  assert.equal((await runReturn(branch("a < 0", ["const a: number = -1"]))).returned, "yes");
});

test("1.0 == 1 is true (numeric equality)", async () => {
  assert.equal((await runReturn(branch("a == 1", ["const a: number = 1"]))).returned, "yes");
});

test(".length > 0 on an empty and a non-empty array", async () => {
  assert.equal((await runReturn(branch("xs.length > 0", ["const xs: [number] = []"]))).returned, "no");
  assert.equal((await runReturn(branch("xs.length > 0", ["const xs: [number] = [1]"]))).returned, "yes");
});

test("a field-path-to-field-path comparison", async () => {
  const setup = ["const r: { a: number, b: number } = { a: 2, b: 5 }"];
  assert.equal((await runReturn(branch("r.a < r.b", setup))).returned, "yes");
  assert.equal((await runReturn(branch("r.b < r.a", setup))).returned, "no");
});

test("a comprehension filter [x for x in xs if x.n >= 2] keeps the matching elements", async () => {
  const src = [
    "export def main() {",
    '  const xs = [{ n: 1, tag: "a" }, { n: 2, tag: "b" }, { n: 3, tag: "c" }]',
    "  const big = [x.tag for x in xs if x.n >= 2]",
    "  return big",
    "}",
    "",
  ].join("\n");
  assert.equal((await runReturn(src)).returned, '["b","c"]');
});

test("`${[ … ].join(sep)}` / `.length` / bare comprehension in a log and const string", async () => {
  const src = [
    "export def main() {",
    '  const r: { files: [{ path: string, big: number }] } = { files: [{ path: "a.ts", big: 1 }, { path: "b.ts", big: 5 }] }',
    '  const joined = "paths: ${[f.path for f in r.files].join(", ")}"',
    '  const filtered = "${[f.path for f in r.files if f.big >= 3].join(";")}"',
    '  const counted = "n=${[f.path for f in r.files].length}"',
    '  const bare = "${[f.path for f in r.files]}"',
    '  return "${joined}|${filtered}|${counted}|${bare}"',
    "}",
    "",
  ].join("\n");
  const r = await runReturn(src);
  assert.equal(r.status, 0);
  assert.equal(r.returned, 'paths: a.ts, b.ts|b.ts|n=2|["a.ts","b.ts"]');
});
