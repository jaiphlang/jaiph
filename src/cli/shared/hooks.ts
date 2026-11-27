import { existsSync, readFileSync } from "node:fs";
import { errText } from "../../errors";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { resolveShell } from "../../runtime";
import type { StepEvent } from "./events";

// Slice-neutral hook core: config discovery, merge, dispatch, and payload
// builders. Shared by interactive `jaiph run` (via `../run/hooks`), `jaiph
// serve`, and `jaiph mcp` (via the workflow-call executor), so the payload
// contract and trust gating live in one place. The emitter-subscription glue
// that only the interactive tree needs stays in `../run/hooks.ts`.

// Hook types live here (next to their only consumers) rather than in the
// layer-0 `src/types.ts`: they are a CLI-run concern, not part of the compiler
// AST schema.

/** Supported hook event names for jaiph run lifecycle. */
export type HookEventName =
  | "run_start"
  | "run_end"
  | "step_start"
  | "step_end";

/** Schema for hooks.json: event name -> array of shell commands to run. */
export interface HookConfig {
  run_start?: string[];
  run_end?: string[];
  step_start?: string[];
  step_end?: string[];
}

/** Payload passed to hook commands (JSON on stdin). */
export interface HookPayload {
  event: HookEventName;
  /** Workflow run id (from runtime; empty for run_start until first step). */
  run_id: string;
  /** Step id (only for step_start/step_end). */
  step_id?: string;
  /** Step kind: workflow, script, prompt. */
  step_kind?: string;
  /** Step name (e.g. main, scan_passes). */
  step_name?: string;
  /** Exit status (step_end: 0 = success; run_end: resolved status). */
  status?: number;
  /** ISO timestamp when event occurred. */
  timestamp: string;
  /** Elapsed ms for step (step_end) or total run (run_end). */
  elapsed_ms?: number;
  /** Absolute path to the workflow file being run. */
  run_path: string;
  /** Workspace root (project directory). */
  workspace: string;
  /** Run directory (logs); set for run_end and step_end when available. */
  run_dir?: string;
  /** Path to run_summary.jsonl; set for run_end when available. */
  summary_file?: string;
  /** Step stdout log path (step_end). */
  out_file?: string;
  /** Step stderr log path (step_end). */
  err_file?: string;
}

const HOOKS_FILENAME = "hooks.json";

/** Path to global hooks config: ~/.jaiph/hooks.json */
export function globalHooksPath(): string {
  return join(homedir(), ".jaiph", HOOKS_FILENAME);
}

/** Path to project-local hooks config: <workspace>/.jaiph/hooks.json */
export function projectHooksPath(workspaceRoot: string): string {
  return join(workspaceRoot, ".jaiph", HOOKS_FILENAME);
}

/**
 * Operator opt-in (`JAIPH_TRUST_PROJECT_HOOKS=1|true`) that trusts the current
 * workspace's project-local `.jaiph/hooks.json`. Absent it, the project file is
 * ignored: its commands run on the *host* CLI, so a cloned/untrusted repo
 * must not execute arbitrary host commands on `jaiph run` without an explicit
 * trust decision.
 * The global `~/.jaiph/hooks.json` is the operator's own and stays trusted.
 * Read from the host env only, never from workflow config — the file must not
 * be able to trust itself.
 */
export function isProjectHooksTrusted(env: Record<string, string | undefined>): boolean {
  return env.JAIPH_TRUST_PROJECT_HOOKS === "1" || env.JAIPH_TRUST_PROJECT_HOOKS === "true";
}

/** Validate and normalize raw JSON to HookConfig. Returns null if invalid. */
export function parseHookConfig(raw: string, sourceLabel: string): HookConfig | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const out: HookConfig = {};
    const events: HookEventName[] = [
      "run_start",
      "run_end",
      "step_start",
      "step_end",
    ];
    for (const event of events) {
      const v = (parsed as Record<string, unknown>)[event];
      if (v === undefined) continue;
      if (!Array.isArray(v)) continue;
      const commands: string[] = [];
      for (const item of v) {
        if (typeof item === "string" && item.length > 0) {
          commands.push(item);
        }
      }
      if (commands.length > 0) {
        out[event] = commands;
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** Load config from path if file exists and is valid JSON. Returns null on missing or invalid. */
function loadHookConfig(path: string): HookConfig | null {
  if (path.includes("\0")) return null;
  // Only `<dir>/hooks.json`. A different basename is not a hooks file.
  const file = join(dirname(path), HOOKS_FILENAME);
  if (resolve(file) !== resolve(path)) return null;
  if (!existsSync(file)) return null;
  try {
    const raw = readFileSync(file, "utf8");
    const config = parseHookConfig(raw, path);
    if (config === null) {
      process.stderr.write(`jaiph hooks: invalid or unsupported config at ${path}, skipping\n`);
      return null;
    }
    return config;
  } catch {
    process.stderr.write(`jaiph hooks: failed to read ${path}, skipping\n`);
    return null;
  }
}

/** Merged config: project-local overrides global for each event. */
export interface MergedHookConfig {
  run_start: string[];
  run_end: string[];
  step_start: string[];
  step_end: string[];
}

function emptyMerged(): MergedHookConfig {
  return {
    run_start: [],
    run_end: [],
    step_start: [],
    step_end: [],
  };
}

/**
 * Load global and project hook configs and merge with precedence:
 * project-local entries override global for each event (per-event override).
 * Returns merged config; if both files absent or invalid, returns empty arrays for all events.
 *
 * `trustProjectHooks` gates the project-local file behind an explicit
 * per-workspace trust decision (finding M-10). When false, a present-and-valid
 * `<workspace>/.jaiph/hooks.json` is ignored (with a one-line stderr notice) so
 * its host commands never run without operator consent; the global
 * `~/.jaiph/hooks.json` is unaffected either way.
 */
export function loadMergedHooks(
  workspaceRoot: string,
  trustProjectHooks: boolean,
): MergedHookConfig {
  const merged = emptyMerged();
  const globalPath = globalHooksPath();
  const projectPath = projectHooksPath(workspaceRoot);

  const globalConfig = loadHookConfig(globalPath);
  const rawProjectConfig = loadHookConfig(projectPath);
  const projectHasCommands =
    rawProjectConfig !== null && Object.keys(rawProjectConfig).length > 0;
  if (projectHasCommands && !trustProjectHooks) {
    process.stderr.write(
      `jaiph hooks: project-local hooks at ${projectPath} are ignored (untrusted workspace) — ` +
        `they run host commands in the CLI process. Set JAIPH_TRUST_PROJECT_HOOKS=1 to trust ` +
        `this workspace. Global ~/.jaiph/hooks.json still runs.\n`,
    );
  }
  const projectConfig = trustProjectHooks ? rawProjectConfig : null;

  const events: HookEventName[] = [
    "run_start",
    "run_end",
    "step_start",
    "step_end",
  ];
  for (const event of events) {
    const projectCommands = projectConfig?.[event];
    const globalCommands = globalConfig?.[event];
    if (projectCommands && projectCommands.length > 0) {
      merged[event] = [...projectCommands];
    } else if (globalCommands && globalCommands.length > 0) {
      merged[event] = [...globalCommands];
    }
  }
  return merged;
}

/**
 * Run all commands registered for the given event with the given payload.
 * Payload is passed as JSON on stdin. Best-effort: failures are logged to stderr
 * and do not throw or affect return value.
 */
export function runHooksForEvent(
  config: MergedHookConfig,
  event: HookEventName,
  payload: HookPayload,
): void {
  const commands = config[event];
  if (!commands || commands.length === 0) return;

  const payloadJson = JSON.stringify(payload);

  for (const cmd of commands) {
    try {
      const child = spawn(resolveShell(), ["-c", cmd], {
        stdio: ["pipe", "ignore", "pipe"],
        env: { ...process.env },
      });
      if (child.stdin) {
        child.stdin.on("error", (err) => {
          process.stderr.write(`jaiph hooks: failed to write payload to ${cmd}: ${err.message}\n`);
        });
      }
      if (child.stdin?.writable) {
        // Best-effort payload delivery. If the hook process exits early,
        // stdin can emit EPIPE asynchronously; the error listener above handles it.
        child.stdin.end(payloadJson, "utf8");
      }
      child.stderr?.on("data", (chunk: Buffer) => {
        process.stderr.write(chunk);
      });
      child.on("error", (err) => {
        process.stderr.write(`jaiph hooks: error running ${cmd}: ${err.message}\n`);
      });
      child.on("close", (code) => {
        if (code !== 0 && code !== null) {
          process.stderr.write(`jaiph hooks: command exited with ${code}: ${cmd}\n`);
        }
      });
    } catch (err) {
      const message = errText(err);
      process.stderr.write(`jaiph hooks: failed to run ${cmd}: ${message}\n`);
    }
  }
}

/**
 * Build the `step_start` hook payload from a parsed runtime step event. One
 * builder for every invocation mode (direct `jaiph run`, `jaiph serve` HTTP
 * runs, `jaiph mcp` tool calls) so the payload contract cannot drift.
 */
export function stepStartHookPayload(
  event: StepEvent,
  stepId: string,
  inputAbs: string,
  workspaceRoot: string,
): HookPayload {
  return {
    event: "step_start",
    run_id: event.run_id,
    step_id: stepId,
    step_kind: event.kind,
    step_name: event.name,
    timestamp: event.ts || new Date().toISOString(),
    run_path: inputAbs,
    workspace: workspaceRoot,
  };
}

/** Build the `step_end` hook payload — shared across all three invocation modes. */
export function stepEndHookPayload(
  event: StepEvent,
  stepId: string,
  inputAbs: string,
  workspaceRoot: string,
): HookPayload {
  return {
    event: "step_end",
    run_id: event.run_id,
    step_id: stepId,
    step_kind: event.kind,
    step_name: event.name,
    status: event.status ?? 1,
    elapsed_ms: event.elapsed_ms ?? 0,
    timestamp: event.ts || new Date().toISOString(),
    run_path: inputAbs,
    workspace: workspaceRoot,
    out_file: event.out_file || undefined,
    err_file: event.err_file || undefined,
  };
}
