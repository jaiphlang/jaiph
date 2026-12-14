// Runtime behaviour of `true` / `false` in conditions: `true` / `false` records
// take the expected `if` / `else if` / `match` branches, and a comprehension
// filter keeps only the `true` elements.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

async function runReturn(src: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-boolif-rt-"));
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
    assert.equal(status, 0);
    return readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8");
  } finally {
    if (existsSync(root)) rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = "type R = { id: string, ok: boolean, maybe: boolean? }";

/** `classify(r)` exercises `if` / `else if` / `?? false` / `match` on the boolean field. */
const CLASSIFY = [
  "def classify(r: R): string {",
  "  const m = match r.ok { true => \"T\", false => \"F\", _ => \"?\" }",
  "  if r.ok == true {",
  '    return "${r.id}:if-true:${m}"',
  "  } else if r.ok != false {",
  '    return "${r.id}:unreachable"',
  "  }",
  "  if r.maybe ?? false == true {",
  '    return "${r.id}:maybe:${m}"',
  "  }",
  '  return "${r.id}:else:${m}"',
  "}",
];

function program(main: string[]): string {
  return [TYPES, ...CLASSIFY, "export def main() {", ...main.map((l) => `  ${l}`), "}", ""].join("\n");
}

test("a `true` record takes the `== true` branch and the `true` match arm", async () => {
  const out = await runReturn(program(['const r: R = { id: "a", ok: true }', "return classify(r)"]));
  assert.equal(out, "a:if-true:T");
});

test("a `false` record skips `== true` / `!= false` and takes the `false` arm", async () => {
  const out = await runReturn(program(['const r: R = { id: "b", ok: false }', "return classify(r)"]));
  assert.equal(out, "b:else:F");
});

test("an optional boolean coalesced with `?? false` compares with `== true`", async () => {
  const out = await runReturn(program(['const r: R = { id: "c", ok: false, maybe: true }', "return classify(r)"]));
  assert.equal(out, "c:maybe:F");
});

test("a comprehension filter keeps only the `true` elements", async () => {
  const out = await runReturn(
    program([
      "const xs: [R] = [{ id: \"a\", ok: true }, { id: \"b\", ok: false }, { id: \"c\", ok: true }]",
      'const kept = [x.id for x in xs if x.ok == true]',
      'const dropped = [x.id for x in xs if x.ok != true]',
      "const flags: [boolean] = [true, false, true]",
      "const t = [f for f in flags if f == true]",
      'return "${kept.join(",")}|${dropped.join(",")}|${t.length}"',
    ]),
  );
  assert.equal(out, "a,c|b|2");
});
