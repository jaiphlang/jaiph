import { canUseAnsi, filterTerminalText } from "../../runtime";
import { buildAsyncIndent, colorize, type ColorCode } from "./log-format";

// Operator log for the long-lived servers `jaiph mcp` and `jaiph serve`.
// It is deliberately NOT a logging framework (no winston / pino / bunyan — that
// would pull a dependency into a package that solved "write a line to stderr"
// with `process.stderr.write`): it wraps the existing injectable stderr `log`
// sink with a label prefix, level colors, and grep-friendly `key=value` tails.
//
// Two channels stay separate. This operator log goes to **stderr only** —
// lifecycle notices, per-call banners, and (opt-in) a mirror of run log
// events. It is never written to MCP stdout (JSON-RPC only) or into an HTTP
// response body (API payloads only). Run LOG/LOGWARN/LOGERR events keep
// their own contract (run_summary.jsonl + the call result text); mirroring them
// here is opt-in via JAIPH_SERVER_LOG_RUNS.

/** Level of a mirrored run log event (drives the mirror line color). */
export type MirrorLevel = "LOG" | "LOGWARN" | "LOGERR";

export interface ServerLog {
  /** Routine operator line (per-call start/end, lifecycle). Plain, grep-friendly. */
  info(message: string): void;
  /** Warning line — yellow when colors are on. */
  warn(message: string): void;
  /** Error line — red when colors are on. */
  error(message: string): void;
  /** Verbose line, emitted only under JAIPH_SERVER_LOG=debug. */
  debug(message: string): void;
  /** True when JAIPH_SERVER_LOG_RUNS opts into mirroring run log events. */
  readonly mirrorRunLog: boolean;
  /**
   * Mirror one run log event to the operator log, colorized by level with
   * the same depth / async-branch subscript indent the interactive `jaiph run`
   * tree uses. The caller must pass an already credential-redacted `message`
   * (the same boundary as the durable journal / call-result text).
   */
  mirror(level: MirrorLevel, message: string, ctx: MirrorContext): void;
}

/** Per-event context for a mirrored run log line. */
export interface MirrorContext {
  runId: string;
  depth: number;
  asyncIndices: number[];
}

/**
 * Operator-log wiring for one def call: the {@link ServerLog}. Injected
 * by the command layer into a `DefCallContext` so `callDef` (the
 * shared choke point for both `jaiph mcp` and `jaiph serve`) emits per-call
 * banners through one path.
 */
export interface OperatorLog {
  log: ServerLog;
}

/**
 * Build the {@link OperatorLog} a server hands to every call: a {@link ServerLog}
 * over the injectable stderr `write` sink (colors only on a TTY sink with
 * `NO_COLOR` unset, verbosity/mirror knobs read from the process env). One
 * factory so `jaiph mcp` and `jaiph serve` wire the operator log identically
 * with a single import.
 */
export function createOperatorLog(opts: {
  label: string;
  write: (line: string) => void;
}): OperatorLog {
  return {
    log: createServerLog({
      label: opts.label,
      write: opts.write,
      colorEnabled: canUseAnsi(process.stderr),
      ...resolveServerLogEnv(process.env),
    }),
  };
}

/** Read the operator-log env knobs (documented in docs/env-vars.md). */
export function resolveServerLogEnv(env: NodeJS.ProcessEnv): {
  debugEnabled: boolean;
  mirrorRunLog: boolean;
} {
  return {
    debugEnabled: /^debug$/i.test((env.JAIPH_SERVER_LOG ?? "").trim()),
    mirrorRunLog: /^(1|true)$/i.test((env.JAIPH_SERVER_LOG_RUNS ?? "").trim()),
  };
}

/**
 * Build an operator log over an injectable stderr `write` sink. `label` is the
 * command prefix (`jaiph mcp` / `jaiph serve`). Colors are applied only when
 * `colorEnabled` (a TTY sink with `NO_COLOR` unset) — never in a pipe or CI.
 * The `write` seam keeps the whole thing unit-testable: a test injects a capture
 * sink and asserts on the lines, exactly like the existing `log` sink.
 */
export function createServerLog(opts: {
  label: string;
  write: (line: string) => void;
  colorEnabled: boolean;
  debugEnabled?: boolean;
  mirrorRunLog?: boolean;
}): ServerLog {
  const { label, write, colorEnabled } = opts;
  const debugEnabled = opts.debugEnabled ?? false;
  const mirrorRunLog = opts.mirrorRunLog ?? false;
  const emit = (message: string, code?: ColorCode): void => {
    const line = `${label}: ${message}`;
    write(code ? colorize(line, code, colorEnabled) : line);
  };
  return {
    mirrorRunLog,
    info: (message) => emit(message),
    warn: (message) => emit(message, "yellow"),
    error: (message) => emit(message, "red"),
    debug: (message) => {
      if (debugEnabled) emit(message, "dim");
    },
    mirror: (level, message, ctx) => {
      const code: ColorCode = level === "LOGERR" ? "red" : level === "LOGWARN" ? "yellow" : "blue";
      // The mirrored message is untrusted model / caller text; strip terminal
      // control sequences before indenting and colorizing it for the operator.
      const safe = filterTerminalText(message);
      const body = `${buildAsyncIndent(ctx.depth, ctx.asyncIndices)}${safe}`;
      const colored = colorEnabled ? colorize(body, code, true) : body;
      write(`${label}: ${colored} run_id=${ctx.runId}`);
    },
  };
}

/** Fields for the per-call start banner line. */
export interface CallStartFields {
  /** Def symbol or entry basename. */
  def: string;
  runId: string;
  /** Present only when the run dir is already known (rarely at start). */
  rundir?: string;
  /** Serve attaches the audit principal; mcp omits it. */
  principal?: string;
  correlationId?: string;
}

/**
 * One-line per-call start banner, e.g.
 * `Running engineer run_id=… rundir=… principal=…`.
 * `run_id` and `rundir` are grep-friendly `key=value` tails.
 */
export function formatCallStartLine(f: CallStartFields): string {
  const parts = [`Running ${f.def}`, `run_id=${f.runId}`];
  if (f.rundir) parts.push(`rundir=${f.rundir}`);
  if (f.principal) parts.push(`principal=${f.principal}`);
  if (f.correlationId) parts.push(`correlation=${f.correlationId}`);
  return parts.join(" ");
}

/** Fields for the per-call end banner line. */
export interface CallEndFields {
  def: string;
  /** Terminal disposition of the call. */
  status: "ok" | "failed" | "cancelled";
  exit: number;
  elapsedMs: number;
  rundir?: string;
  principal?: string;
  correlationId?: string;
}

/**
 * One-line per-call end banner, e.g.
 * `Finished engineer status=ok exit=0 elapsed_ms=1234 rundir=…`. Carries the
 * terminal status, exit code, elapsed wall time, and the run dir when known.
 */
export function formatCallEndLine(f: CallEndFields): string {
  const parts = [
    `Finished ${f.def}`,
    `status=${f.status}`,
    `exit=${f.exit}`,
    `elapsed_ms=${f.elapsedMs}`,
  ];
  if (f.rundir) parts.push(`rundir=${f.rundir}`);
  if (f.principal) parts.push(`principal=${f.principal}`);
  if (f.correlationId) parts.push(`correlation=${f.correlationId}`);
  return parts.join(" ");
}
