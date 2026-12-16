// A nested `def` / named `prompt` reads the scope at its declaration line
// (lexical scope): a name bound later — a comprehension element or a
// branch-local const that shadows an enclosing name at the call site — never
// leaks into its body, with its value or its static type.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

/** Run `main` (validated, echo agent) and return its status, `log` lines, and return value. */
async function run(lines: string[]): Promise<{ status: number; log: string; returned: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-nested-def-scope-"));
  try {
    const jh = join(root, "m.jh");
    writeFileSync(jh, [...lines, ""].join("\n"));
    const agent = join(root, "echo-agent");
    writeFileSync(agent, "#!/usr/bin/env bash\ncat\n", { mode: 0o755 });
    const { scriptsDir } = buildScripts(jh, join(root, "out"));
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        ...process.env,
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_SCRIPTS: scriptsDir,
        JAIPH_WORKSPACE: root,
        JAIPH_AGENT_BACKEND: "cursor",
        JAIPH_AGENT_COMMAND: agent,
      },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain([]);
    const dir = runtime.getRunDir();
    const outName = readdirSync(dir).find((f) => f.endsWith("def__main.out"));
    const rv = join(dir, "return_value.txt");
    return {
      status,
      log: outName ? readFileSync(join(dir, outName), "utf8") : "",
      returned: existsSync(rv) ? readFileSync(rv, "utf8") : "",
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a nested def reads the enclosing binding at its declaration, not a call-site shadow", async () => {
  const r = await run([
    "export def main() {",
    '  const who = "outer"',
    "  def inner() {",
    '    return "${who}"',
    "  }",
    '  const xs = ["shadow"]',
    "  const a = [inner() for who in xs]",
    '  log "${a}"',
    '  if who == "outer" {',
    '    const who = "branch"',
    '    log "${inner()}"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.log, '["outer"]\nouter\n');
});

test("a nested def keeps the enclosing number's value and type inside a comprehension over strings", async () => {
  const r = await run([
    "type S = { v: number }",
    "export def main() {",
    "  const n: number = 7",
    "  def inner(): S {",
    "    return { v: n }",
    "  }",
    '  const strs = ["x", "y"]',
    "  const a = [inner() for n in strs]",
    "  return a",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, '[{"v":7},{"v":7}]');
});

test("a nested prompt interpolates the enclosing binding at its declaration, not a call-site shadow", async () => {
  const r = await run([
    "export def main() {",
    '  const who = "outer"',
    '  prompt ask(x) = "${who}-${x}"',
    '  if who == "outer" {',
    '    const who = "branch"',
    '    const r = prompt ask("q")',
    '    log "${r}"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0);
  // The echo agent's transcript lands in the log; only the declaration-site value may appear.
  assert.match(r.log, /outer-q/);
  assert.doesNotMatch(r.log, /branch/);
});
