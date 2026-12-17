// A nested `def` / named `prompt` reads the scope at its declaration line
// (lexical scope), including an enclosing `catch` / `recover` failure binding.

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

test("a nested def / prompt / catch inside a catch or recover body reads the enclosing failure binding", async () => {
  // The validator rejected these as unknown identifiers, while the runtime's
  // declaration-line snapshot (and the nested catch body) holds the binding.
  const caught = await run([
    "script boom = 'echo bad >&2; exit 1'",
    "export def main() {",
    "  boom() catch (e) {",
    "    def show(): string {",
    '      return "def:${e}"',
    "    }",
    '    prompt ask() = "prompt:${e}"',
    "    const s = show()",
    "    const a = prompt ask()",
    "    boom() catch (e2) {",
    '      return "${s}|outer:${e} inner:${e2}|${a}"',
    "    }",
    "  }",
    "}",
  ]);
  assert.equal(caught.status, 0);
  assert.match(caught.returned, /^def:bad\|outer:bad inner:bad\|.*prompt:bad/s);
  const recovered = await run([
    // Fails once, then succeeds, so the recover body runs exactly once.
    "script flaky = 'if [ -f flaky.done ]; then exit 0; fi; touch flaky.done; echo bad >&2; exit 1'",
    "export def main() {",
    "  flaky() recover (f) {",
    "    def again(): string {",
    '      return "recover:${f}"',
    "    }",
    "    const g = again()",
    "    return g",
    "  }",
    "}",
  ]);
  assert.equal(recovered.status, 0);
  assert.equal(recovered.returned, "recover:bad");
});
