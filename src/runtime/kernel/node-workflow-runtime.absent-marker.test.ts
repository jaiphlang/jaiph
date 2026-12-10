import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { ABSENT_ARG } from "../../runtime";

// Security: the reserved absent-argument marker (ABSENT_ARG) is the host's own
// out-of-band "argument omitted" signal, honoured only on the entry path that
// binds host-supplied arguments. Data equal to the marker (a nested call's
// string argument, a record field) must reach a nested def unchanged, never
// drop the argument to its default. And an unbound declared parameter must not
// fall through to a same-named environment variable.

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-absentmarker-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** Run a program's `main`, returning its exit status and canonical return value. */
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
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  return { status, returned };
}

test("a nested def given a string argument equal to the marker receives that string, not its default", async () => {
  await withTempDir(async (root) => {
    const src = [
      'def echo(s: string = "DEFAULT") {',
      "  return \"got[${s}]\"",
      "}",
      "export def main() {",
      `  return echo("${ABSENT_ARG}")`,
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, `got[${ABSENT_ARG}]`);
  });
});

test("a record field equal to the marker passed into a nested def is received unchanged", async () => {
  await withTempDir(async (root) => {
    const src = [
      'def echo(s: string = "DEFAULT") {',
      "  return \"got[${s}]\"",
      "}",
      "export def main() {",
      `  const r = { v: "${ABSENT_ARG}" }`,
      "  return echo(r.v)",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, src)).returned, `got[${ABSENT_ARG}]`);
  });
});

// The "unbound declared parameter resolves to '' not the env value" criterion is
// pinned as a direct `interpolate` unit test in `src/config.test.ts`: a required
// parameter is always bound after this fix (the marker no longer drops it), and
// the validator rejects a bare `${opt}` on an optional one, so there is no .jh
// program that leaves a declared parameter unbound at an interpolation site.
