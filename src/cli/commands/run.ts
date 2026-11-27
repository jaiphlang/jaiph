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
import { buildStepDisplayParamPairs, formatNamedParamsForDisplay } from "../shared/format-params.js";
import {
  colorPalette,
  resolveFailureDetails,
  hasFatalRuntimeStderr,
  latestRunFiles,
  failedStepArtifactPaths,
  formatRunTimeoutMessage,
} from "../shared/errors";
import { readReturnValue } from "../shared/run-meta";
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
  "  --env KEY=VALUE    grant KEY to matching `use` clauses (repeatable); --env KEY forwards the host value.\n" +
  "                     Values are not placed on the runner process env, only into subprocesses that `use` the key.\n" +
  "  --                 end of jaiph flags; remaining args go to def main\n" +
  "  -h, --help         show this help\n\n" +
  "Examples:\n" +
  "  jaiph run ./flows/review.jh \"review this diff\"\n" +
  "  jaiph run --workspace ./app ./flows/fix.jh\n";
import {
  styleKeywordLabel,
  formatElapsedDuration,
  formatRunningBottomLine,
} from "../run/progress";
import { loadMergedHooks, registerHooksSubscriber, isProjectHooksTrusted } from "../run/hooks";
import { resolveRuntimeEnv } from "../shared/env";
import { preflightAgentCredentials } from "../shared/preflight-credentials";
import { planUseEnvs } from "../shared/use-envs";
import { colorize, formatJaiphRunningBannerLines } from "../run/display";
import { createRunEmitter } from "../run/emitter";
import { exportRunTelemetry } from "../telemetry/otlp";
import {
  createStderrParser,
  createRunState,
  registerStateSubscriber,
  registerTTYSubscriber,
  tickNonTTYHeartbeat,
  nonTTYHeartbeatTickMs,
  wireStreams,
  type TTYContext,
} from "../run/stderr-handler";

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
  const inputStat = statSync(inputAbs);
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

    process.stdout.write(formatJaiphRunningBannerLines(basename(inputAbs)));

    const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
    const graphFile = join(outDir, ".jaiph-module-graph.json");
    writeModuleGraph(graphFile, graph);

    const emitter = createRunEmitter();
    const runState = createRunState();
    const ttyCtx: TTYContext = {
      isTTY,
      colorEnabled,
      startedAt,
      runningInterval: undefined,
      nonTTYHeartbeatInterval: undefined,
      nonTTYHeartbeatStep: null,
    };

    registerStateSubscriber(emitter, runState);
    registerTTYSubscriber(emitter, ttyCtx);
    registerHooksSubscriber(emitter, hooksConfig, inputAbs, workspaceRoot);

    writeWorkflowRootLabel(mod, runArgs, colorEnabled, isTTY, startedAt);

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

    if (isTTY) {
      ttyCtx.runningInterval = setInterval(() => {
        const elapsedSec = (Date.now() - startedAt) / 1000;
        process.stdout.write("\r" + formatRunningBottomLine("main", elapsedSec) + "\u001b[K");
      }, 1000);
    } else {
      const hbMs = nonTTYHeartbeatTickMs();
      ttyCtx.nonTTYHeartbeatInterval = setInterval(() => {
        tickNonTTYHeartbeat(ttyCtx);
      }, hbMs);
    }

    const onLine = createStderrParser(emitter);
    const splitter = wireStreams(hostRun.child, onLine, ttyCtx);
    const childExit = await hostRun.done;
    splitter.flush();

    if (childExit.signal && runState.capturedStderr.trim().length === 0) {
      runState.capturedStderr = `Process terminated by signal ${childExit.signal}`;
    }

    if (ttyCtx.runningInterval !== undefined) {
      clearInterval(ttyCtx.runningInterval);
      ttyCtx.runningInterval = undefined;
      process.stdout.write("\r\u001b[K");
    }
    if (ttyCtx.nonTTYHeartbeatInterval !== undefined) {
      clearInterval(ttyCtx.nonTTYHeartbeatInterval);
      ttyCtx.nonTTYHeartbeatInterval = undefined;
    }

    return await reportResult(
      runState.capturedStderr, childExit.status, childExit.signal, startedAt, hostRun.runtimeEnv,
      emitter, runState.journalRunId, inputAbs, workspaceRoot, childExit.runDir, childExit.summaryFile,
    );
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

function writeWorkflowRootLabel(
  mod: ReturnType<typeof parsejaiph>,
  runArgs: string[],
  colorEnabled: boolean,
  isTTY: boolean,
  startedAt: number,
): void {
  const rootLabel = "def main";
  const mainWf = mod.defs.find((w) => w.name === "main");
  const rootParamsSuffix =
    runArgs.length > 0
      ? colorize(
          formatNamedParamsForDisplay(
            buildStepDisplayParamPairs(runArgs, mainWf?.params, { positionalStyle: "numeric" }),
          ),
          "dim",
          colorEnabled,
        )
      : "";
  process.stdout.write(`${styleKeywordLabel(rootLabel)}${rootParamsSuffix}\n`);
  if (isTTY) {
    process.stdout.write("\n" + formatRunningBottomLine("main", 0));
  }
}

async function reportResult(
  capturedStderr: string,
  exitStatus: number,
  signal: NodeJS.Signals | null,
  startedAt: number,
  runtimeEnv: Record<string, string | undefined>,
  emitter: ReturnType<typeof createRunEmitter>,
  journalRunId: string,
  inputAbs: string,
  workspaceRoot: string,
  runDir: string | undefined,
  summaryFile: string | undefined,
): Promise<number> {
  const elapsedMs = Date.now() - startedAt;
  const elapsedLabel = formatElapsedDuration(elapsedMs);
  // The run dir / summary file come from the launcher (which also persisted the
  // audit-chain key beside the journal).
  await exportRunTelemetry({ runDir, def: "main", exitStatus, signal, env: process.env });
  const runtimeDebugEnabled = runtimeEnv.JAIPH_DEBUG === "true";
  const runtimeErrorPrinted = hasFatalRuntimeStderr(capturedStderr, runtimeDebugEnabled);
  const resolvedStatus = exitStatus !== 0 || runtimeErrorPrinted ? 1 : 0;

  emitter.emit("run_end", {
    event: "run_end",
    run_id: journalRunId,
    status: resolvedStatus,
    elapsed_ms: elapsedMs,
    timestamp: new Date().toISOString(),
    run_path: inputAbs,
    workspace: workspaceRoot,
    run_dir: runDir,
    summary_file: summaryFile,
  });

  const palette = colorPalette();
  if (resolvedStatus === 0) {
    // Match TTY spacing: tree lines use double newlines between rows; non-TTY uses single `\n` per row.
    const passPrefix = process.stdout.isTTY ? "" : "\n";
    process.stdout.write(
      `${passPrefix}${palette.green}\u2713 PASS${palette.reset} def main ${palette.dim}(${elapsedLabel})${palette.reset}\n`,
    );
    // Print workflow return value (if any) on its own line, separated by a blank line.
    // The runtime writes return_value.txt only when the entry def returns a value.
    const returnValue = readReturnValue(runDir);
    if (returnValue !== undefined && returnValue.length > 0) {
      const trimmed = returnValue.endsWith("\n") ? returnValue.slice(0, -1) : returnValue;
      process.stdout.write(`\n${trimmed}\n`);
    }
    return 0;
  }

  const failureDetails = resolveFailureDetails(capturedStderr, summaryFile, {
    code: exitStatus,
    runDir,
  });
  process.stderr.write("\n");
  process.stderr.write(
    `${palette.red}\u2717 FAIL${palette.reset} def main ${palette.dim}(${elapsedLabel})${palette.reset}\n`,
  );
  if (failureDetails.shouldPrintSummaryLine) {
    process.stderr.write(`  ${failureDetails.summary}\n`);
  }
  if (runDir) {
    process.stderr.write(`  Logs: ${runDir}\n`);
    if (summaryFile) {
      process.stderr.write(`  Summary: ${summaryFile}\n`);
    }
    const fromSummary = summaryFile ? failedStepArtifactPaths(summaryFile) : {};
    const files =
      fromSummary.out !== undefined || fromSummary.err !== undefined
        ? { out: fromSummary.out, err: fromSummary.err }
        : latestRunFiles(runDir);
    if (files.out) process.stderr.write(`    out: ${files.out}\n`);
    if (files.err) process.stderr.write(`    err: ${files.err}\n`);
    if (failureDetails.failedStepOutput) {
      process.stderr.write("\n  Output of failed step:\n");
      for (const line of failureDetails.failedStepOutput.split("\n")) {
        process.stderr.write(`    ${line}\n`);
      }
    }
  }

  return resolvedStatus;
}

