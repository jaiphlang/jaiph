// A `match` whose arms produce records evaluates to the matching arm's record:
// a typed def's `return match …` hands its caller the record, and a
// `const r = match …` reads fields off it (`r.backend`).

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

const HEAD = [
  'type Usage = { backend: "claude" | "cursor", logged_in: boolean }',
  `script read_claude = 'echo "{\\"backend\\":\\"claude\\",\\"logged_in\\":true}"' returns Usage`,
  `script read_cursor = 'echo "{\\"backend\\":\\"cursor\\",\\"logged_in\\":false}"' returns Usage`,
  'export def usage(backend: "claude" | "cursor"): Usage {',
  "  return match backend {",
  '    "claude" => read_claude()',
  "    _ => read_cursor()",
  "  }",
  "}",
];

async function run(body: string[], entry: string, args: string[]): Promise<{ status: number; returnValue: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-match-record-rt-"));
  try {
    const jh = join(root, "m.jh");
    writeFileSync(jh, [...HEAD, ...body, ""].join("\n"));
    const { scriptsDir } = buildScripts(jh, root);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
      JAIPH_SCRIPTS: scriptsDir,
      JAIPH_WORKSPACE: root,
    };
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), { env, cwd: root, suppressLiveEvents: true });
    const status = await runtime.runRoot(entry, args);
    const file = join(runtime.getRunDir(), "return_value.txt");
    return { status, returnValue: existsSync(file) ? readFileSync(file, "utf8") : "" };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a typed def returning a match returns the matching arm's record", async () => {
  assert.deepEqual(await run([], "usage", ["cursor"]), {
    status: 0,
    returnValue: '{"backend":"cursor","logged_in":false}',
  });
  assert.deepEqual(await run([], "usage", ["claude"]), {
    status: 0,
    returnValue: '{"backend":"claude","logged_in":true}',
  });
});

test("const r = match … then r.backend reads the field; a caller reads the def's record", async () => {
  const body = [
    "export def main(b: string) {",
    '  const r = match b { "claude" => read_claude(), _ => read_cursor() }',
    "  const u = usage(r.backend)",
    '  return "${r.backend} ${r.logged_in} ${u.logged_in}"',
    "}",
  ];
  assert.deepEqual(await run(body, "main", ["claude"]), { status: 0, returnValue: "claude true true" });
  assert.deepEqual(await run(body, "main", ["other"]), { status: 0, returnValue: "cursor false false" });
});
