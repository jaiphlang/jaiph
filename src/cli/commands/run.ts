import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { errText } from "../../errors";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve, extname } from "node:path";
import { basename } from "node:path";
import { parsejaiph } from "../../parser";
import {
  buildScripts,
  buildScriptsFromGraph,
  loadModuleGraph,
  writeModuleGraph,
} from "../../transpiler";
import { canUseAnsi } from "../../runtime";
import { resolveModuleMetadata, metadataToConfig } from "../../config";
import { formatRunTimeoutMessage } from "../shared/errors";
import { detectWorkspaceRoot } from "../shared/paths";
import { hasHelpFlag, parseArgs, resolveEnvPairs } from "../shared/usage";
import { launchHostRun } from "../shared/host-run";
import type { jaiphModule } from "../../types";

const RUN_USAGE =
  "Usage: jaiph run [--target <dir>] [--raw] [--workspace <dir>] [--env KEY[=VALUE]]... <file.jh> [--] [args...]\n\n" +
  "Parse, validate, and run a Jaiph file. Requires `export def main` in the input file.\n\n" +
  "  --target <dir>     keep emitted scripts and run metadata under <dir>\n" +
  "  --raw              skip banner, progress tree, hooks, and failure footer; inherited stdio\n" +
  "  --workspace <dir>  workspace root for import resolution (default: auto-detect from the .jh file)\n" +
  "  --env KEY=VALUE    grant KEY to matching `use` / `env` clauses (repeatable); --env KEY forwards the host value.\n" +
  "                     Values are not placed on the runner process env, only into subprocesses whose `use` / `env` clause requests the key.\n" +
  "  --                 end of jaiph flags; remaining args go to def main\n" +
  "  -h, --help         show this help\n\n" +
  "Examples:\n" +
  "  jaiph run ./flows/review.jh \"review this diff\"\n" +
  "  jaiph run --workspace ./app ./flows/fix.jh\n";
import { loadMergedHooks, registerHooksSubscriber, isProjectHooksTrusted } from "../run/hooks";
import { resolveRuntimeEnv } from "../shared/env";
import { preflightAgentCredentials } from "../shared/preflight-credentials";
import { planUseEnvs } from "../shared/use-envs";
import { writeRunningBanner, writeWorkflowRootLabel } from "../run/intro";
import { createRunEmitter } from "../run/emitter";
import { exportRunTelemetry } from "../telemetry/otlp";
import { createRunState, registerStateSubscriber } from "../run/stderr-handler";
import { startProgressSession } from "../run/progress-session";
import { reportRunResult } from "../run/report";

export async function runWorkflow(rest: string[]): Promise<number> {
  if (hasHelpFlag(rest)) {
    process.stdout.write(RUN_USAGE);
    return 0;
  }
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(rest, "run");
  } catch (err) {
    return failWith(err);
  }
  const { target, raw, workspace, env, positional } = parsed;
  const input = positional[0];
  const runArgs = positional.slice(1);
  if (!input) {
    process.stderr.write("jaiph run requires a .jh file path\n");
    return 1;
  }
  let extraEnv: Record<string, string>;
  try {
    extraEnv = resolveEnvPairs(env, process.env);
  } catch (err) {
    return failWith(err);
  }
  const inputAbs = resolve(input);
  const workspaceRoot = workspace ? resolve(workspace) : detectWorkspaceRoot(dirname(inputAbs));
  if (workspace) {
    if (!existsSync(workspaceRoot)) {
      process.stderr.write(`--workspace path does not exist: ${workspaceRoot}\n`);
      return 1;
    }
    if (!statSync(workspaceRoot).isDirectory()) {
      process.stderr.write(`--workspace path is not a directory: ${workspaceRoot}\n`);
      return 1;
    }
  }
  let inputStat;
  try {
    inputStat = statSync(inputAbs);
  } catch {
    process.stderr.write(`jaiph run: cannot read ${input}\n`);
    return 1;
  }
  const ext = extname(inputAbs);
  if (!inputStat.isFile() || ext !== ".jh") {
    process.stderr.write("jaiph run expects a single .jh file\n");
    return 1;
  }

  if (raw) {
    return runWorkflowRaw(inputAbs, workspaceRoot, target, runArgs, extraEnv);
  }

  const hooksConfig = loadMergedHooks(workspaceRoot, isProjectHooksTrusted(process.env));
  const graph = loadModuleGraph(inputAbs, workspaceRoot);
  const mod = graph.modules.get(inputAbs)!.ast;
  if (!hasExportedMain(mod)) {
    process.stderr.write("jaiph run requires `export def main` in the input file\n");
    return 1;
  }
  const resolvedModuleMetadata = resolveModuleMetadata(mod, process.env);
  const effectiveConfig = metadataToConfig(resolvedModuleMetadata);

  const outDir = target ? resolve(target) : mkdtempSync(join(tmpdir(), "jaiph-run-"));
  const shouldCleanup = !target;
  try {
    const colorEnabled = canUseAnsi();
    const isTTY = !!process.stdout.isTTY;
    const startedAt = Date.now();
    const runId = randomUUID();

    // Preflight inspects the resolved runner env (backend + granted credentials)
    // before launch. `launchHostRun` rebuilds the same env from `effectiveConfig`;
    // this cheap pure call plus the `--env` merge reproduces the keys the preflight
    // reads, so the gate matches what the runner would see.
    const preflightEnv = { ...resolveRuntimeEnv(effectiveConfig, workspaceRoot, inputAbs), ...extraEnv };
    const credPreflight = preflightAgentCredentials({
      mod,
      inputAbs,
      runtimeEnv: preflightEnv,
    });
    if (reportPreflight(credPreflight.warnings, credPreflight.errors)) return 1;
    const usePlan = planUseEnvs(graph, new Set(Object.keys(extraEnv)));
    if (reportPreflight([], usePlan.errors)) return 1;

    writeRunningBanner(basename(inputAbs));

    const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
    const graphFile = join(outDir, ".jaiph-module-graph.json");
    writeModuleGraph(graphFile, graph);

    const emitter = createRunEmitter();
    const runState = createRunState();

    registerStateSubscriber(emitter, runState);
    registerHooksSubscriber(emitter, hooksConfig, inputAbs, workspaceRoot);

    writeWorkflowRootLabel(mod, runArgs, colorEnabled, isTTY);

    emitter.emit("run_start", {
      event: "run_start",
      run_id: runId,
      timestamp: new Date().toISOString(),
      run_path: inputAbs,
      workspace: workspaceRoot,
    });

    // The single host launcher owns runner env, the audit-chain key, the `--env`
    // grant file, the meta file, the wall-clock timeout, SIGINT/SIGTERM handling
    // (opted in here), and cleanup of the off-process files. This path adds the
    // progress UI (stream wiring, TTY heartbeat) on top of the piped child.
    const hostRun = launchHostRun({
      inputAbs,
      workspaceRoot,
      outDir,
      scriptsDir,
      graphFile,
      def: "main",
      args: runArgs,
      extraEnv,
      effectiveConfig,
      stdio: "pipe",
      runId,
      manageSignals: true,
      onTimeout: (timeoutSec) => {
        runState.capturedStderr += `${formatRunTimeoutMessage(timeoutSec)}\n`;
      },
    });

    const session = startProgressSession(hostRun.child, emitter, { isTTY, colorEnabled, startedAt });
    const childExit = await hostRun.done;
    session.stop();

    if (childExit.signal && runState.capturedStderr.trim().length === 0) {
      runState.capturedStderr = `Process terminated by signal ${childExit.signal}`;
    }

    // The run dir / summary file come from the launcher (which also persisted the
    // audit-chain key beside the journal).
    await exportRunTelemetry({
      runDir: childExit.runDir, def: "main", exitStatus: childExit.status, signal: childExit.signal, env: process.env,
    });
    return await reportRunResult({
      capturedStderr: runState.capturedStderr,
      exitStatus: childExit.status,
      startedAt,
      runtimeEnv: hostRun.runtimeEnv,
      emitter,
      journalRunId: runState.journalRunId,
      inputAbs,
      workspaceRoot,
      runDir: childExit.runDir,
      summaryFile: childExit.summaryFile,
      preStepError: runState.preStepLogErr,
    });
  } finally {
    if (shouldCleanup) {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

/**
 * Raw mode: skip banner, tree, hooks, and failure footer. Inherited stdio so
 * `__JAIPH_EVENT__` lines flow to the caller. Used for embedding.
 */
async function runWorkflowRaw(
  inputAbs: string,
  workspaceRoot: string,
  target: string | undefined,
  runArgs: string[],
  extraEnv: Record<string, string>,
): Promise<number> {
  const mod = parsejaiph(readFileSync(inputAbs, "utf8"), inputAbs);
  if (!hasExportedMain(mod)) {
    process.stderr.write("jaiph run requires `export def main` in the input file\n");
    return 1;
  }
  const resolvedModuleMetadata = resolveModuleMetadata(mod, process.env);
  const effectiveConfig = metadataToConfig(resolvedModuleMetadata);
  const outDir = target ? resolve(target) : mkdtempSync(join(tmpdir(), "jaiph-run-"));
  const shouldCleanup = !target;
  try {
    // Same single host launcher as the interactive path, with inherited stdio so
    // `__JAIPH_EVENT__` lines flow to the caller. Raw mode now gets a run id
    // (`JAIPH_RUN_ID`) and always a fresh chain key, so its journal is keyed and
    // verifiable like every other run. Raw mode loads the graph in the runner
    // (no `graphFile`) and skips the graph-wide `use` pre-flight.
    const { scriptsDir } = buildScripts(inputAbs, outDir, workspaceRoot);
    const hostRun = launchHostRun({
      inputAbs,
      workspaceRoot,
      outDir,
      scriptsDir,
      def: "main",
      args: runArgs,
      extraEnv,
      effectiveConfig,
      stdio: "inherit",
      runId: randomUUID(),
    });
    const childExit = await hostRun.done;
    await exportRunTelemetry({
      runDir: childExit.runDir,
      def: "main",
      exitStatus: childExit.status,
      signal: childExit.signal,
      env: process.env,
    });
    return childExit.status;
  } finally {
    if (shouldCleanup) {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

function hasExportedMain(mod: jaiphModule): boolean {
  return mod.defs.some((w) => w.name === "main") && mod.exports.includes("main");
}

/** Write an error's message to stderr and return exit code 1. */
function failWith(err: unknown): 1 {
  process.stderr.write(`${errText(err)}\n`);
  return 1;
}

/** Print preflight warnings, then errors; returns true when the errors mean the run must abort. */
function reportPreflight(warnings: string[], errors: string[]): boolean {
  for (const w of warnings) {
    process.stderr.write(`${w}\n`);
  }
  if (errors.length > 0) {
    for (const e of errors) {
      process.stderr.write(`${e}\n`);
    }
    return true;
  }
  return false;
}
