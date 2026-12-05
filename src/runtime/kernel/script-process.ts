import { spawn } from "node:child_process";
import { createReadStream, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import type { TypeRef } from "../../types";
import { errText } from "../../errors";
import { resolveInterpreterFromShebang } from "../../parser";
import { killProcessTreeEscalating, spawnInOwnGroup, trackChildGroup } from "./portability";
import { checkScriptReturns, type TypeWorld } from "./schema";
import type { StepResult } from "./runtime-mock";

/**
 * Script-step subprocess execution, extracted from `node-workflow-runtime.ts`.
 * `runScriptProcess` is the single public entry the runtime calls (and the unit
 * tests call directly, instead of casting to a private method). It hides
 * shebang/interpreter resolution, the stdout tee + backpressure, the
 * single-settle guard, the idle-output kill, and the mapping of E2BIG / ENOENT
 * spawn failures to step results. No instance state is involved — every helper
 * here is a plain function.
 */

/**
 * Where a `stdin <value> -> script()` connect gets the bytes it feeds to the
 * child. A small value already resolved in scope (a string, a `${…}` ref) is
 * `bytes`; an output handle from a completed producer (a def call, or a bound
 * `recover`/`catch` failure) is `file` — the child reads it as a stream from
 * disk, so a multi-megabyte producer is never slurped into a JS string first.
 * An `fd` source is the still-running previous stage's live stdout: in a
 * pipeline (`stdin gen() -> upper() -> count()`) the stages run concurrently.
 * Each stage tees its stdout — writes the `.out` capture chunk-by-chunk and
 * pipes the same stream into the next stage's stdin — so producer and consumer
 * overlap, peak RSS does not track the payload, and the audit log is complete.
 */
export type StdinSource =
  | { kind: "bytes"; bytes: string }
  | { kind: "file"; path: string }
  | { kind: "fd"; stream: Readable };

export type StepIO = {
  // Accept `Buffer` so a leaf's stdout can be streamed to disk without decoding
  // each chunk into a V8 string — 64 MiB of stdout would otherwise churn the JS
  // heap with transient string garbage and inflate peak RSS even though nothing
  // is retained. `log` lines and prompt output still pass strings.
  appendOut: (chunk: string | Buffer) => void;
  appendErr: (chunk: string | Buffer) => void;
  /**
   * When set, aborting this signal terminates the leaf-step subprocess spawned
   * in `spawnAndCapture` (SIGTERM → SIGKILL) so the idle-output kill watchdog
   * can stop a step that has gone silent. Only wired for `script` steps.
   */
  killSignal?: AbortSignal;
};

/**
 * Test seam for the script/shell subprocess spawn. Swapped out in unit tests so
 * the resolved interpreter + argv can be asserted on the spawn call itself
 * without side effects (mirrors `_portability.spawn` in `portability.ts`).
 */
export const _scriptSpawn = { spawn };

/**
 * Byte size of the argv + env block a spawn would have to pass to the kernel.
 * Mirrors the exec(3) accounting the OS uses when it rejects with `E2BIG`:
 * every argv string and every `KEY=VALUE` env pair costs its UTF-8 length plus
 * one NUL terminator. Used only to annotate an oversized-argv failure with the
 * attempted size — a diagnostic, not a hard limit check.
 */
function argvEnvByteSize(command: string, args: string[], env: NodeJS.ProcessEnv): number {
  let bytes = Buffer.byteLength(command) + 1;
  for (const a of args) bytes += Buffer.byteLength(a) + 1;
  for (const key of Object.keys(env)) {
    const val = env[key];
    if (val === undefined) continue;
    // KEY=VALUE plus the NUL terminator (the `=` is the +1 inside byteLength math below).
    bytes += Buffer.byteLength(key) + 1 + Buffer.byteLength(val) + 1;
  }
  return bytes;
}

/**
 * Diagnostic stderr text for a spawn failure, shared by the synchronous-throw
 * and asynchronous `'error'`-event paths so both settle identically. `E2BIG`
 * (argv + env exceed the OS `ARG_MAX`) maps to a stable `E_ARGV_TOO_LARGE`
 * marker carrying the attempted byte count; a missing interpreter keeps its
 * existing diagnosable wording; anything else falls back to the raw error text.
 */
function spawnFailureText(
  err: unknown,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  interpreter: string | undefined,
): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "E2BIG") {
    const bytes = argvEnvByteSize(command, args, env);
    return `E_ARGV_TOO_LARGE: ${bytes} bytes (ARG_MAX exceeded)`;
  }
  if (code === "ENOENT" && interpreter) {
    return `script interpreter "${interpreter}" not found — install it or fix the script shebang`;
  }
  return errText(err);
}

/**
 * Spawn a child process, stream stdout/stderr into io and collect them into
 * the StepResult. When `interpreter` is set, a spawn ENOENT (the interpreter
 * binary is missing on PATH) is turned into a diagnosable Jaiph error naming
 * the interpreter instead of a raw `spawn <name> ENOENT`.
 */
function spawnAndCapture(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  io: StepIO | undefined,
  interpreter?: string,
  stdin?: StdinSource,
  // Invoked synchronously the moment the child is spawned, before any await.
  // A pipeline uses it to receive this stage's teed stdout (PassThrough) and
  // pipe it into the next stdin, so all stages spawn in one tick and overlap.
  onSpawn?: (stdout: Readable | undefined) => void,
): Promise<StepResult> {
  return new Promise((resolve) => {
    // Output handle: the child's stdout is streamed straight to disk through
    // `io.appendOut` (the step's `.out` capture) and is NEVER accumulated into
    // a JS string here. A discarded statement call therefore holds no bytes in
    // memory (the 64 MiB no-slurp pin); a force site reads the capture back
    // via `forceValue`. `streamed: true` tells `executeManagedStep` the files
    // are already written. stderr stays small and is kept for diagnostics.
    let error = "";
    const killSignal = io?.killSignal;
    // Single-settle guard shared by the normal close/error paths and the
    // idle-output kill watchdog, so the step resolves exactly once.
    let settled = false;
    const settle = (result: StepResult): void => {
      if (settled) return;
      settled = true;
      killSignal?.removeEventListener("abort", onIdleKill);
      resolve(result);
    };
    // A synchronous throw from `spawn` (notably `E2BIG` when argv + env exceed
    // the OS `ARG_MAX`) must fail the step exactly like the async `'error'`
    // event — never reject this Promise, or the run vanishes with no
    // STEP_END/RUN_END. Settle a status-1 failure with the same diagnostic.
    // stdin[0]: a `bytes`/`file`/`fd` source is fed as `pipe`. An `fd` source
    // (the previous pipeline stage's live stdout) is relayed below through a
    // backpressured `.pipe()` so this stage and the previous `.out` capture
    // can both read it (tee). Every other step keeps stdin `ignore` so the
    // child never blocks on a closed tty.
    const stdinMode = stdin !== undefined ? "pipe" : "ignore";
    let child: ReturnType<typeof _scriptSpawn.spawn>;
    try {
      // `detached` on POSIX puts the script (and any subtree it spawns) in its
      // own process group so the idle-output kill can signal the whole group.
      // The leader forwards SIGINT/SIGTERM to that group (see child-groups.ts).
      child = _scriptSpawn.spawn(command, args, {
        cwd,
        env,
        stdio: [stdinMode, "pipe", "pipe"],
        detached: spawnInOwnGroup,
      });
    } catch (err) {
      const msg = spawnFailureText(err, command, args, env, interpreter);
      error += msg;
      io?.appendErr(msg);
      // The child never spawned, so drain the upstream stage's stdout (an `fd`
      // source) here or it would hang, un-read, and the upstream never reaches
      // `close`.
      if (stdin?.kind === "fd") {
        try {
          stdin.stream.destroy();
        } catch {
          // best-effort: upstream may have already gone away
        }
      }
      settle({ status: 1, output: "", error, streamed: true });
      return;
    }
    // Track the child's process group so the leader forwards SIGINT/SIGTERM to
    // it (it no longer shares the leader's group once detached).
    trackChildGroup(child);
    // Tee stdout: write `.out` and, when this is a non-terminal pipeline
    // stage, copy the same chunks into a PassThrough the next stage pipes
    // into its stdin. A PassThrough buffers until that pipe attaches, so
    // early chunks are not lost. Pause the child if the tee fills.
    child.stderr?.setEncoding("utf8");
    const handoff = onSpawn && child.stdout ? new PassThrough() : undefined;
    // While `handoffLive`, this stage's stdout is teed into the downstream
    // stdin and the child is back-pressured when that tee fills. Once the
    // downstream consumer stops reading — its stdin closed / EPIPE'd, or it
    // never spawned — it destroys the handoff; we then drop the tee and keep
    // draining stdout to the `.out` capture only, so this producer finishes
    // instead of blocking on a full handoff forever (documented in
    // docs/language.md next to the stdin pipeline section).
    let handoffLive = handoff !== undefined;
    child.stdout?.on("data", (chunk: Buffer) => {
      io?.appendOut(chunk);
      if (handoffLive && handoff && !handoff.write(chunk)) child.stdout?.pause();
    });
    if (handoff) {
      // The downstream destroys/ends the handoff when it stops reading; drop
      // the back-pressure so the producer drains to `.out` and settles.
      const dropHandoff = (): void => {
        if (!handoffLive) return;
        handoffLive = false;
        child.stdout?.resume();
      };
      handoff.on("drain", () => {
        if (handoffLive) child.stdout?.resume();
      });
      child.stdout?.on("end", () => handoff.end());
      child.stdout?.on("error", () => handoff.destroy());
      handoff.on("close", dropHandoff);
      handoff.on("error", dropHandoff);
      onSpawn?.(handoff);
    } else if (onSpawn) {
      onSpawn(undefined);
    }
    // Idle-output kill watchdog: when the step's kill signal fires the leaf
    // has produced no output for JAIPH_STEP_IDLE_KILL_SEC. Terminate the child
    // (SIGTERM → SIGKILL) and settle a failure immediately. We do NOT wait for
    // `close`: a descendant that outlived the child while holding the stdout
    // write end (the classic hung-subtree case) would otherwise keep the pipe
    // open — and the run stuck — indefinitely. Destroying the pipes here
    // releases Node's handles so the runtime moves on regardless (mirrors the
    // prompt watchdog settle in prompt.ts).
    let idleKilled = false;
    function onIdleKill(): void {
      if (idleKilled || settled) return;
      idleKilled = true;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid);
      try {
        child.stdout?.destroy();
        child.stderr?.destroy();
        // End the tee so a downstream stage piping from it sees EOF and settles
        // instead of blocking on a half-open handoff.
        handoff?.end();
      } catch {
        // best-effort cleanup
      }
      const msg =
        "step terminated: no new output within the idle-output kill timeout (JAIPH_STEP_IDLE_KILL_SEC)";
      settle({ status: 1, output: "", error: error ? `${error}\n${msg}` : msg, streamed: true });
    }
    if (killSignal) {
      if (killSignal.aborted) onIdleKill();
      else killSignal.addEventListener("abort", onIdleKill, { once: true });
    }
    // stderr stays utf8 — it is small and accumulated for diagnostics.
    // stdout stays undecoded (Buffer chunks) so the `.out` tee never allocates
    // a matching JS string.
    child.stderr?.on("data", (chunk: string) => {
      error += chunk;
      io?.appendErr(chunk);
    });
    child.on("error", (err) => {
      const msg = spawnFailureText(err, command, args, env, interpreter);
      error += msg;
      io?.appendErr(msg);
      // An async spawn failure (e.g. a missing interpreter → ENOENT) leaves the
      // upstream stage's teed stdout un-read; drain it so the producer doesn't
      // block (mirrors the synchronous-throw path above).
      if (stdin?.kind === "fd") {
        try {
          stdin.stream.destroy();
        } catch {
          // best-effort: upstream may have already gone away
        }
      }
      settle({ status: 1, output: "", error, streamed: true });
    });
    child.on("close", (code) => {
      const status = typeof code === "number" ? code : 1;
      // No `returnValue`: a successful call's value is its stdout on disk, read
      // back by `forceValue` only at a force site. `output` stays empty.
      settle({ status, output: "", error, streamed: true });
    });
    // Feed the `stdin <value> -> script()` source to the child, then close the
    // stream. Attached last, after the stdout/stderr readers, so a payload
    // larger than the pipe buffer (megabytes) never deadlocks a child that
    // echoes its input. A `file` source is piped as a read stream — the
    // producer's bytes are never slurped into a JS string (the stdin no-slurp
    // pin). An `fd` source (live previous-stage stdout) is relayed through a
    // backpressured `.pipe()` so this child and the previous `.out` capture
    // both see every chunk (tee). An EPIPE on a child that exits early is
    // ignored: the exit code already settled the step.
    if (stdin !== undefined && child.stdin) {
      const childStdin = child.stdin;
      childStdin.on("error", () => {});
      if (stdin.kind === "bytes") {
        childStdin.end(stdin.bytes, "utf8");
      } else if (stdin.kind === "fd") {
        const upstream = stdin.stream;
        upstream.on("error", () => {});
        // If our stdin closes (this stage read enough and exited, e.g. a
        // `head -c 10` that EPIPE'd the write end), destroy the upstream tee so
        // its producer stops being back-pressured and drains to `.out` instead
        // of blocking on a full handoff forever.
        childStdin.on("close", () => {
          try {
            upstream.destroy();
          } catch {
            // best-effort: upstream may have already gone away
          }
        });
        upstream.pipe(childStdin);
      } else {
        const rs = createReadStream(stdin.path);
        rs.on("error", () => {
          try {
            childStdin.end();
          } catch {
            // best-effort: child may have already exited
          }
        });
        rs.pipe(childStdin);
      }
    }
  });
}

/**
 * Run `exec` (a script subprocess) under a script's `returns T`. An untyped
 * script is a pass-through. For a typed one, the stdout is teed into memory (a
 * typed script emits exactly one JSON value, not a byte stream, so this is
 * bounded by design) while still streaming to the step's capture. On a 0 exit
 * the buffer is strictly parsed and checked against T; the checked record rides
 * on `returnRecord` for the capture site to bind into `records`. A parse/shape
 * mismatch fails the step (status 1) and writes the diagnostic to the step's
 * stderr, so STEP_END, the run tree, and a `catch` / `recover` binding all see
 * why a 0-exit script failed its returns check. A non-zero exit fails as today,
 * without parsing.
 */
export async function runTypedScript(
  world: TypeWorld,
  script: { name: string; returns?: string; returnsRef?: TypeRef },
  filePath: string,
  io: StepIO | undefined,
  exec: (io: StepIO | undefined) => Promise<StepResult>,
): Promise<StepResult> {
  if (script.returns === undefined && script.returnsRef === undefined) return exec(io);
  const chunks: Buffer[] = [];
  const teeIo: StepIO = {
    appendOut: (c) => {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      io?.appendOut(c);
    },
    appendErr: (c) => io?.appendErr(c),
    ...(io?.killSignal ? { killSignal: io.killSignal } : {}),
  };
  const result = await exec(teeIo);
  if (result.status !== 0) return result;
  const checked = checkScriptReturns(world, script, filePath, Buffer.concat(chunks).toString("utf8"));
  if (checked.ok) return { ...result, returnRecord: checked.value };
  teeIo.appendErr(`${checked.error}\n`);
  return { ...result, status: 1, error: checked.error };
}

/** Working directory for a script step: the workspace root, else the module dir. */
function scriptCwd(env: NodeJS.ProcessEnv, fallbackFilePath: string): string {
  return env.JAIPH_WORKSPACE && env.JAIPH_WORKSPACE.length > 0
    ? env.JAIPH_WORKSPACE
    : dirname(fallbackFilePath);
}

/**
 * Resolve the interpreter to spawn for an emitted script from its shebang
 * line. Emitted scripts always carry a shebang (`buildScriptFiles`); a script
 * without one falls back to bash (Jaiph's default script language) rather
 * than depending on the OS exec bit.
 */
function resolveScriptInterpreter(
  scriptPath: string,
): { ok: true; command: string; prefixArgs: string[] } | { ok: false; error: string } {
  let firstLine: string;
  try {
    const content = readFileSync(scriptPath, "utf8");
    const nl = content.indexOf("\n");
    firstLine = nl === -1 ? content : content.slice(0, nl);
  } catch {
    return { ok: false, error: `script file not found or unreadable: ${scriptPath}` };
  }
  const interp = resolveInterpreterFromShebang(firstLine);
  if (!interp) return { ok: true, command: "bash", prefixArgs: [] };
  return { ok: true, command: interp.command, prefixArgs: interp.prefixArgs };
}

/**
 * Run an emitted `script` file as a managed subprocess and return its
 * `StepResult`. Resolves the interpreter from the script's shebang and spawns
 * `<interpreter> <scriptPath> <args…>` explicitly — this does not depend on the
 * OS honoring the shebang line (Windows) or on the file's exec bit (stripped
 * bit / `noexec` mounts); the shebang is still written into the file so it
 * stays directly executable by hand on POSIX.
 */
export function runScriptProcess(opts: {
  scriptsDir: string | undefined;
  scriptName: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwdFallback: string;
  io?: StepIO;
  stdin?: StdinSource;
  onSpawn?: (stdout: Readable | undefined) => void;
}): Promise<StepResult> {
  const { scriptsDir, scriptName, args, env, cwdFallback, io, stdin, onSpawn } = opts;
  if (!scriptsDir) {
    return Promise.resolve({ status: 1, output: "", error: "JAIPH_SCRIPTS not set for script execution" });
  }
  const scriptPath = join(scriptsDir, scriptName);
  const interp = resolveScriptInterpreter(scriptPath);
  if (!interp.ok) return Promise.resolve({ status: 1, output: "", error: interp.error });
  return spawnAndCapture(
    interp.command,
    [...interp.prefixArgs, scriptPath, ...args],
    env,
    scriptCwd(env, cwdFallback),
    io,
    interp.command,
    stdin,
    onSpawn,
  );
}
