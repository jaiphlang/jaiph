import {
  runHooksForEvent,
  stepStartHookPayload,
  stepEndHookPayload,
} from "./hooks";
import { redactCredentials } from "../../runtime";
import { launchHostRun } from "./host-run";
import { deliverRunTelemetryDetached } from "../telemetry/otlp";
import type { StepEvent, LogEvent } from "./events";
import { formatCallStartLine, formatCallEndLine } from "./server-log";
import { collectHostRun } from "./workflow-call-exec";
import { DEFAULT_OUTPUT_CAPS } from "./workflow-call-types";
import type {
  OutputCaps,
  DefCallContext,
  DefCallEnvironment,
  DefCallResult,
} from "./workflow-call-types";

// Public surface of the workflow-call slice. Execution owns the launch here
// (`callDef` needs the resolved runner env for live-log redaction); output
// capture + result composition live in the sibling `workflow-call-exec.ts`, and
// the shared shapes + output-cap primitives live in `workflow-call-types.ts`.
// They are re-exported here so callers (and the executor tests) keep a single
// import site.
export {
  attachOutputCollector,
  composeResult,
} from "./workflow-call-exec";
export {
  DEFAULT_OUTPUT_CAPS,
  TRUNCATION_MARKER,
  capBytes,
} from "./workflow-call-types";
export type {
  CollectedOutput,
  OutputCaps,
  DefCallContext,
  DefCallEnvironment,
  DefCallResult,
} from "./workflow-call-types";

/**
 * Execute one workflow call on the host — the same spawn path as `jaiph run --raw`.
 *
 * The caller supplies `runId` so it can register the run before the child
 * exits (the HTTP server needs the id while the run is still `running`).
 *
 * Success text, in order of preference: the workflow's return value
 * (`return_value.txt`), collected `log` output, or a completion note.
 */
export async function callDef(
  env: DefCallEnvironment,
  defSymbol: string,
  positionalArgs: string[],
  runId: string,
  ctx?: DefCallContext,
  caps: OutputCaps = DEFAULT_OUTPUT_CAPS,
): Promise<DefCallResult> {
  const startedAt = Date.now();
  if (env.hooks) {
    runHooksForEvent(env.hooks, "run_start", {
      event: "run_start",
      run_id: runId,
      timestamp: new Date().toISOString(),
      run_path: env.inputAbs,
      workspace: env.workspaceRoot,
    });
  }

  // Operator log (stderr only): per-call start banner + optional workflow-log
  // mirror. The run dir is not yet known at start (read from the meta file
  // after exit), so it lands on the end line.
  const operator = ctx?.operator;
  operator?.log.info(
    formatCallStartLine({
      def: defSymbol,
      runId,
      principal: ctx?.principal,
      correlationId: ctx?.correlationId,
    }),
  );

  // The single host launcher owns env construction, the audit-chain key, the
  // `--env` grant file, the meta file, the wall-clock timeout, cleanup, and
  // persisting the chain key beside the journal.
  const hostRun = launchHostRun({
    inputAbs: env.inputAbs,
    workspaceRoot: env.workspaceRoot,
    outDir: env.outDir,
    scriptsDir: env.scriptsDir,
    graphFile: env.graphFile,
    def: defSymbol,
    args: positionalArgs,
    extraEnv: env.extraEnv,
    effectiveConfig: env.effectiveConfig,
    stdio: "pipe",
    runId,
  });
  ctx?.onCancelHandle?.(hostRun.cancel);

  // Redaction is name-based over env values. `--env` values are off the runner
  // env, so redact against them explicitly; the resolved runner env (backend
  // credentials) is known once the launcher builds it.
  const redactEnv = { ...hostRun.runtimeEnv, ...env.extraEnv };
  const onLogEvent = buildLogMirrorHandler(operator, runId, redactEnv);
  const onStepEvent = buildStepEventHandler(env, ctx);
  const result = await collectHostRun(hostRun, defSymbol, caps, onStepEvent, onLogEvent, redactEnv);

  if (operator) {
    const status = result.signal ? "cancelled" : result.isError ? "failed" : "ok";
    operator.log.info(
      formatCallEndLine({
        def: defSymbol,
        status,
        exit: result.exitStatus ?? 0,
        elapsedMs: Date.now() - startedAt,
        rundir: result.runDir,
        principal: ctx?.principal,
        correlationId: ctx?.correlationId,
      }),
    );
  }

  if (env.hooks) {
    runHooksForEvent(env.hooks, "run_end", {
      event: "run_end",
      run_id: runId,
      status: result.isError ? (result.exitStatus || 1) : 0,
      elapsed_ms: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
      run_path: env.inputAbs,
      workspace: env.workspaceRoot,
      run_dir: result.runDir,
    });
  }
  // One export per call — the shared choke point covering every MCP tool call and
  // HTTP `jaiph serve` invocation. Detached (fire-and-forget): returning here lets
  // the caller mark the run terminal and release its execution-concurrency slot
  // before best-effort delivery, so an unreachable backend can never delay a
  // terminal result or hold a slot. Delivery failures are tracked as bounded
  // metrics; never changes the call result. (The audit-chain key was persisted
  // beside the journal by `launchHostRun`.)
  deliverRunTelemetryDetached({
    runDir: result.runDir,
    def: defSymbol,
    exitStatus: result.exitStatus ?? 0,
    signal: result.signal ?? null,
    env: process.env,
    // Principal + correlation surface on telemetry only (OTLP resource attrs,
    // Sentry tags) — deliberately not written into the run's journal.
    identity: { principal: ctx?.principal, correlationId: ctx?.correlationId },
  });
  return result;
}

/**
 * Combined per-step-event handler for one call: dispatches the step hooks
 * (when configured) and forwards the caller's progress callback.
 */
function buildStepEventHandler(
  env: DefCallEnvironment,
  ctx: DefCallContext | undefined,
): (ev: StepEvent) => void {
  return (ev) => {
    if (env.hooks) {
      if (ev.type === "STEP_START") {
        runHooksForEvent(env.hooks, "step_start", stepStartHookPayload(ev, ev.id, env.inputAbs, env.workspaceRoot));
      } else {
        runHooksForEvent(env.hooks, "step_end", stepEndHookPayload(ev, ev.id, env.inputAbs, env.workspaceRoot));
      }
    }
    ctx?.onStep?.(ev.kind, ev.name);
  };
}

/**
 * Build the run-log mirror handler for one call, or `undefined` when
 * mirroring is off (the default) or there is no operator log. When on, every
 * run LOG/LOGWARN/LOGERR event is mirrored to the operator log (stderr),
 * colorized by level with the same depth / async-branch subscript indent as the
 * interactive tree. The message is credential-redacted through the same
 * boundary as the durable journal / call-result text — `redactEnv` is the
 * runner env plus `--env` passthrough so a secret can never leak to stderr.
 */
function buildLogMirrorHandler(
  operator: DefCallContext["operator"],
  runId: string,
  redactEnv: Record<string, string | undefined>,
): ((ev: LogEvent) => void) | undefined {
  if (!operator || !operator.log.mirrorRunLog) return undefined;
  return (ev) => {
    operator.log.mirror(ev.type, redactCredentials(ev.message, redactEnv), {
      runId,
      depth: ev.depth,
      asyncIndices: ev.async_indices,
    });
  };
}
