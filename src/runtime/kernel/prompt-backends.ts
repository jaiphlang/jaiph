import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";

/**
 * Indirection seam for the agent-backend spawn, so tests can observe the child
 * env (credential scrub + named-prompt `use` injection) without launching a
 * real backend. Production uses `node:child_process.spawn` unchanged.
 */
export const _backendSpawn = { spawn: nodeSpawn };
import { PassThrough } from "node:stream";
import { parseStream, type StreamWriter } from "./stream-parser";
import { killProcessTreeEscalating, spawnInOwnGroup, trackChildGroup } from "./portability";
import { scrubPromptEnv } from "./env-allowlist";
import {
  buildBackendArgs,
  isCustomCommand,
  DEFAULT_PROMPT_COMPLETION_GRACE_MS,
  DEFAULT_PROMPT_IDLE_TIMEOUT_MS,
  DEFAULT_PROMPT_MAX_DURATION_MS,
  promptIdleTimeoutReason,
  promptMaxDurationReason,
  type BackendResult,
  type PromptConfig,
  type PromptSource,
  type PromptUsage,
} from "./prompt-config";
import { commandExists, prepareClaudeEnv, removeClaudeConfigDir, watchClaudeUsageLimit } from "./prompt-claude";
import { runCodexBackend } from "./prompt-codex";

/**
 * Indirection seam for the Codex HTTP backend, so tests can observe the
 * request env (credential scrub + named-prompt `use` injection) without a
 * real HTTP call. Production uses `runCodexBackend` unchanged.
 */
export const _codexBackend = { run: runCodexBackend };

/**
 * Merge named-prompt `use` grants over a scrubbed env. Injected last so they
 * survive the scrub (and, for claude, the env prep). Anonymous prompts pass
 * no `useEnv` and stay sterile.
 */
function applyUseEnv(
  childEnv: NodeJS.ProcessEnv,
  useEnv: NodeJS.ProcessEnv | undefined,
): NodeJS.ProcessEnv {
  if (!useEnv) return childEnv;
  for (const [key, value] of Object.entries(useEnv)) {
    if (value !== undefined) childEnv[key] = value;
  }
  return childEnv;
}

// Subprocess backend dispatch (`runBackend`) and the three-layer prompt
// watchdog. Split out of `prompt.ts` so each prompt concern stays under the
// analyzability line cap. Codex (HTTP) lives in `prompt-codex.ts`.

type PromptWatchdog = {
  /** Record backend activity (an stdout/stderr chunk); resets the idle timer. */
  bump: () => void;
  /** Record that the backend emitted its terminal result event (Layer 1). */
  markComplete: (finalSoFar: string) => void;
  /** Stop all timers; call once the prompt has settled. */
  clear: () => void;
};

/**
 * Install the three watchdog layers over a spawned backend child process:
 *
 *  1. Completion grace — once the backend signals completion (`markComplete`),
 *     give it `completionGraceMs` to exit on its own, then terminate it and
 *     settle with success. Fixes the case where `claude -p` finishes the work
 *     but the process never exits (so the output stream never closes).
 *  2. Idle timeout — if no output arrives for `idleTimeoutMs`, treat the run
 *     as hung mid-work, terminate it, and settle with failure (status 1) so the
 *     runtime's retry/backoff loop takes over.
 *  3. Absolute cap — terminate and fail past `maxDurationMs` regardless of
 *     activity, as a backstop against slow-but-not-idle hangs.
 *
 * `onExpire(status, reason, finalSoFar)` fires at most once. By the time it
 * runs the child has already been sent SIGTERM (escalating to SIGKILL after a
 * short delay), so the caller only needs to settle its promise.
 */
export function installPromptWatchdog(
  child: ChildProcess,
  config: PromptConfig,
  backend: string,
  stderr: NodeJS.WritableStream,
  onExpire: (status: number, reason: string, finalSoFar: string) => void,
): PromptWatchdog {
  const completionGraceMs = config.completionGraceMs ?? DEFAULT_PROMPT_COMPLETION_GRACE_MS;
  const idleTimeoutMs = config.idleTimeoutMs ?? DEFAULT_PROMPT_IDLE_TIMEOUT_MS;
  const maxDurationMs = config.maxDurationMs ?? DEFAULT_PROMPT_MAX_DURATION_MS;

  let fired = false;
  let idleTimer: NodeJS.Timeout | undefined;
  let maxTimer: NodeJS.Timeout | undefined;
  let graceTimer: NodeJS.Timeout | undefined;
  let lastFinal = "";

  const clear = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    if (maxTimer) clearTimeout(maxTimer);
    if (graceTimer) clearTimeout(graceTimer);
    idleTimer = maxTimer = graceTimer = undefined;
  };

  const killChild = (): void => {
    const pid = child.pid;
    if (!pid) {
      return;
    }
    // Terminate the backend and any descendants it spawned. On win32 this
    // taskkill /T already force-kills the tree, so the SIGKILL escalation
    // is a documented no-op there (see killProcessTree).
    killProcessTreeEscalating(pid);
  };

  const expire = (status: number, reason: string): void => {
    if (fired) return;
    fired = true;
    clear();
    stderr.write(`jaiph: ${reason}; terminating ${backend} backend.\n`);
    killChild();
    onExpire(status, reason, lastFinal);
  };

  const armIdle = (): void => {
    if (idleTimeoutMs <= 0) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () => expire(1, promptIdleTimeoutReason(idleTimeoutMs)),
      idleTimeoutMs,
    );
    idleTimer.unref?.();
  };

  if (maxDurationMs > 0) {
    maxTimer = setTimeout(
      () => expire(1, promptMaxDurationReason(maxDurationMs)),
      maxDurationMs,
    );
    maxTimer.unref?.();
  }
  armIdle();

  return {
    bump: () => armIdle(),
    markComplete: (finalSoFar: string) => {
      lastFinal = finalSoFar;
      if (completionGraceMs <= 0 || fired || graceTimer) return;
      graceTimer = setTimeout(
        () =>
          expire(
            0,
            `prompt completed but ${backend} did not exit within ${Math.round(completionGraceMs / 1000)}s`,
          ),
        completionGraceMs,
      );
      graceTimer.unref?.();
    },
    clear,
  };
}

/**
 * Consume a handle-sourced prompt body to a string at the send site. Used only
 * by the codex HTTP backend, which must build a JSON body and so cannot stream;
 * this reads the handle stream once, here, never earlier in `runPromptStep`.
 */
function consumePromptSource(source: PromptSource): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const rs = source.open();
    rs.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    rs.on("error", reject);
    rs.on("end", () => resolve(Buffer.concat(chunks).toString("utf8") + source.suffix));
  });
}

/** Run the backend process and parse its streaming output. */
export function runBackend(
  config: PromptConfig,
  promptText: string,
  writer: StreamWriter,
  execEnv: NodeJS.ProcessEnv = process.env,
  stderr: NodeJS.WritableStream = process.stderr,
  /** Named-prompt `use` keys (granted host secrets) injected on top of the scrubbed env. */
  useEnv?: NodeJS.ProcessEnv,
  /**
   * A kept output-handle body (`prompt x` / `prompt ${x}`). Stdin backends
   * (claude / custom) stream the file at `promptSource.path` into the child so a
   * multi-megabyte handle is never slurped into a JS string; codex / cursor read
   * it at the send site.
   */
  promptSource?: PromptSource,
  /**
   * The run's cooperative-cancellation signal. The subprocess backends are
   * terminated by the leader's OS-signal forwarding to their process group;
   * codex has no subprocess, so the signal is handed to the HTTP backend to
   * destroy the in-flight request on abort.
   */
  signal?: AbortSignal,
): Promise<BackendResult> {
  // Codex uses HTTP API, not a CLI subprocess, but the named-prompt `use`
  // contract is identical: the request env is the scrubbed env plus the
  // granted `use` keys, injected last.
  if (config.backend === "codex") {
    const requestEnv = applyUseEnv(scrubPromptEnv(execEnv, config.backend), useEnv);
    if (!promptSource) return _codexBackend.run(config, promptText, writer, stderr, requestEnv, signal);
    return consumePromptSource(promptSource).then((text) =>
      _codexBackend.run(config, text, writer, stderr, requestEnv, signal),
    );
  }

  // Pre-flight check for claude backend
  if (config.backend === "claude" && !commandExists("claude")) {
    stderr.write(
      'jaiph: agent.backend is "claude" but the Claude CLI (claude) was not found in PATH. ' +
      'Install the Anthropic Claude CLI or set agent.backend = "cursor" (or JAIPH_AGENT_BACKEND=cursor).\n',
    );
    return Promise.resolve({ final: "", status: 1 });
  }

  return new Promise((resolve) => {
    const { command, args } = buildBackendArgs(config, promptText);
    const isClaude = config.backend === "claude";
    const isCustom = isCustomCommand(config);
    // The agent subprocess never inherits the workflow env verbatim: it gets
    // the base environment, JAIPH_* control keys, and this backend's own
    // credential keys only. `--env`-injected secrets (e.g. GITHUB_TOKEN) stay
    // with trusted `run` steps and never reach the model.
    let childEnv: NodeJS.ProcessEnv = scrubPromptEnv(execEnv, config.backend);
    // Ephemeral Claude config dir (seeded auth/settings under the OS temp dir)
    // to remove when the run settles — on success, failure, or signal.
    let claudeCleanupDir: string | undefined;
    const removeClaudeCleanupDir = (): void => {
      removeClaudeConfigDir(claudeCleanupDir);
      claudeCleanupDir = undefined;
    };
    if (isClaude) {
      const prepared = prepareClaudeEnv(childEnv, config.workspaceRoot);
      claudeCleanupDir = prepared.cleanupDir;
      if (prepared.error) {
        stderr.write(`${prepared.error}\n`);
        removeClaudeCleanupDir();
        resolve({ final: "", status: 1 });
        return;
      }
      if (prepared.warning) {
        stderr.write(`${prepared.warning}\n`);
      }
      childEnv = prepared.env;
    }
    childEnv = applyUseEnv(childEnv, useEnv);
    // Cursor: stdin is not used (prompt is passed as arg), stderr passes through to caller.
    // Claude / custom: stdin receives prompt, stdout is parsed or collected raw.
    const useStdin = isClaude || isCustom;
    // `detached` on POSIX puts the backend (and any tool subprocesses / MCP
    // servers it spawns) in its own process group so the prompt watchdog's
    // `killProcessTreeEscalating` signals the whole group, not just the backend
    // pid. The leader forwards SIGINT/SIGTERM to that group (see child-groups.ts).
    const child = _backendSpawn.spawn(command, args, {
      stdio: useStdin ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      env: childEnv,
      detached: spawnInOwnGroup,
    });
    trackChildGroup(child);

    // Single-settle guard shared by the normal-exit path and every watchdog.
    let settled = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    // Extra stream to tear down on settle (the claude `merged` PassThrough).
    let extraStream: { destroy: () => void } | undefined;
    // A usage limit seen in the claude stream; reported only when the backend
    // fails, so a run that recovers (or merely mentions a limit) stays a success.
    const limitWatch = watchClaudeUsageLimit();
    // Token usage / cost from the stream's `result` event; kept on every
    // settle path (a graced completion settles before the stream closes).
    let spend: PromptUsage | undefined;
    const settle = (final: string, status: number): void => {
      if (settled) return;
      settled = true;
      watchdog.clear();
      // Release Node's handles on the child's pipes. Without this, a descendant
      // that outlives the child while holding the stdout write end (the classic
      // `claude -p` hang) keeps these streams — and the event loop — alive even
      // after we've terminated the child and resolved. Destroying here lets the
      // runtime move on (and ultimately exit) regardless.
      try {
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        extraStream?.destroy();
      } catch {
        // best-effort cleanup
      }
      removeClaudeCleanupDir();
      const limit = status !== 0 ? limitWatch.limit() : undefined;
      resolve({ final, status, ...(limit ? { limit } : {}), ...(spend ? { spend } : {}) });
    };

    // Settle from a process-end event (`exit` / `close`). A `code === null`
    // means the backend was terminated by a signal (e.g. an OOM SIGKILL) rather
    // than exiting on its own: a failure named by the signal, so retry/recover
    // takes over instead of passing truncated output. Script steps already treat
    // a null code as status 1; this gives the agent backends the same rule. The
    // watchdog's completion-grace path settles with success *before* its own
    // kill lands, so by the time that kill's close event reaches here `settled`
    // is already true and this is a no-op — a graced completion keeps status 0.
    const settleFromExit = (
      final: string,
      code: number | null,
      signal: NodeJS.Signals | null,
    ): void => {
      if (settled) return;
      const endCode = code ?? exitCode;
      const endSignal = signal ?? exitSignal;
      if (endCode === null) {
        stderr.write(`jaiph: agent backend killed by ${endSignal ?? "a signal"}\n`);
        settle(final, 1);
        return;
      }
      settle(final, endCode);
    };

    // Watchdog layers (completion grace / idle / absolute cap). For custom
    // commands only layers 2 and 3 apply — there is no result event to trigger
    // layer 1, so markComplete is simply never called.
    const watchdog = installPromptWatchdog(
      child,
      config,
      isCustom ? command : config.backend,
      stderr,
      (status, _reason, finalSoFar) => settle(finalSoFar, status),
    );

    child.on("error", (err) => {
      stderr.write(`jaiph: failed to start ${command}: ${err.message}\n`);
      settle("", 1);
    });
    child.on("exit", (code, signal) => {
      exitCode = code;
      exitSignal = signal;
    });

    if (useStdin && child.stdin) {
      if (promptSource) {
        // Kept handle: stream the bytes into the child's stdin so the body is
        // never slurped into a JS string, then append any `returns` schema
        // instruction. Mirrors the `stdin <handle> -> script()` source.
        const stdin = child.stdin;
        const rs = promptSource.open();
        rs.on("error", () => stdin.end());
        rs.on("end", () => {
          if (promptSource.suffix) stdin.write(promptSource.suffix);
          stdin.end();
        });
        rs.pipe(stdin, { end: false });
      } else {
        child.stdin.write(promptText);
        child.stdin.end();
      }
    }

    // Custom commands: collect raw stdout without JSON stream parsing.
    if (isCustom) {
      let final = "";
      let wroteHeader = false;
      child.stderr?.pipe(stderr);
      child.stderr?.on("data", () => watchdog.bump());
      child.stdout?.on("data", (chunk: Buffer) => {
        watchdog.bump();
        const text = chunk.toString();
        if (!wroteHeader) {
          writer.writeFinal("Final answer:\n");
          wroteHeader = true;
        }
        writer.writeFinal(text);
        final += text;
      });
      child.on("close", (code, signal) => {
        settleFromExit(final, code, signal);
      });
      return;
    }

    let parseInput: import("node:stream").Readable;
    if (isClaude) {
      // Claude: merge stdout + stderr for parsing (matches bash `2>&1 |` behavior)
      const merged = new PassThrough();
      child.stdout?.pipe(merged);
      child.stderr?.pipe(merged);
      child.on("close", () => merged.end());
      parseInput = merged;
      extraStream = merged;
    } else {
      // Cursor: parse only stdout; pipe stderr through to process stderr
      parseInput = child.stdout!;
      child.stderr?.pipe(stderr);
    }

    parseStream(parseInput, writer, {
      onComplete: (finalSoFar) => watchdog.markComplete(finalSoFar),
      onLine: isClaude ? limitWatch.onLine : undefined,
      onSpend: (s) => {
        spend = s;
      },
    }).then((final) => {
      // Stream ended — process closed, or the watchdog already killed it and
      // settled (in which case `settleFromExit` here is a no-op).
      const code = child.exitCode ?? exitCode;
      const signal = child.signalCode ?? exitSignal;
      if (code !== null || signal !== null) {
        settleFromExit(final, code, signal);
      } else {
        child.on("close", (c, s) => settleFromExit(final, c, s));
      }
    });

    // Reset the idle watchdog on every chunk. Attached after parseStream so the
    // cursor backend (whose stdout IS the parse input) does not drop the first
    // chunk to a premature switch into flowing mode.
    child.stdout?.on("data", () => watchdog.bump());
    child.stderr?.on("data", () => watchdog.bump());
  });
}
