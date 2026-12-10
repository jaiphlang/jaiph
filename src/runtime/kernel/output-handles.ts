import { closeSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { StepResult } from "./runtime-mock";
import type { StdinSource } from "./script-process";

// Async output handles: the deferred-value model behind `async ref(...)`,
// `const x = call()`, and `recover`/`catch` bindings. A call's bytes live on
// disk (a `valueFile` capture) until a force site slurps them; a handle is the
// registry entry that resolves to that result. Owned here so the runtime
// orchestrator only sees the small `OutputHandles` surface plus three pure
// helpers (`forceValue`, `handleStdinSource`, `readFilePreview`).

// Registry-key label for an async handle. Internal id ONLY — for the registry
// Map and the invalid-handle diagnostic, NEVER a detection marker. Whether a
// scope variable is a handle is decided out of band (the runtime's
// `scope.handles` map), not by inspecting a captured string, so a script/agent
// string that happens to read `__JAIPH_HANDLE__1` can never be mistaken for one.
const HANDLE_PREFIX = "__JAIPH_HANDLE__";

/**
 * The single pattern that recognizes a bare `"${ident}"` operand — a `stdin`,
 * `prompt`, or connect value that is nothing but one `${name}` reference, which
 * the handle paths treat specially (stream the named handle's file instead of
 * slurping it). Any decoration around the reference falls through to the normal
 * interpolate-then-slurp path. Captures the identifier in group 1.
 */
export const BARE_HANDLE_RE = /^"\$\{([A-Za-z_][A-Za-z0-9_]*)\}"$/;

export function formatInvalidAsyncHandleError(handleId: string): string {
  return `invalid async handle "${handleId}" — the handle was never created or was already consumed`;
}

type AsyncHandle = {
  ref: string;
  promise: Promise<StepResult>;
  resolved?: StepResult;
};

/**
 * Slurp a step result's output handle to the string a force site sees
 * (`const x = call()`, `${x}` interpolation, argv, `if`/`match` subject). An
 * eager `returnValue` (def `return "…"`, prompt answer, match value) wins;
 * otherwise the bytes live in `valueFile` on disk and are read + trimmed here —
 * this is the one place a call result is materialized into V8, and it may be a
 * multi-megabyte (OOM-able) read by design. Falls back to the in-memory
 * `output` for results that never wrote a capture file.
 */
export function forceValue(r: StepResult): string {
  if (r.returnValue !== undefined) return r.returnValue;
  if (r.valueFile) {
    try {
      return readFileSync(r.valueFile, "utf8").trim();
    } catch {
      return "";
    }
  }
  return (r.output ?? "").trim();
}

/** The stdin source a resolved output handle feeds to a `stdin -> script()` child. */
export function handleStdinSource(r: StepResult): StdinSource {
  if (r.returnValue !== undefined) return { kind: "bytes", bytes: r.returnValue };
  if (r.valueFile) return { kind: "file", path: r.valueFile };
  return { kind: "bytes", bytes: (r.output ?? "").trim() };
}

/**
 * First up-to-`limit` bytes of a file as a preview string (bounded read, never a
 * slurp), plus whether the read filled its byte limit (`cut` — the file has more
 * bytes past the preview). A caller redacting the preview uses `cut` so a credential
 * the cut may have split in half is handled before redaction (see `redactAndBound`).
 */
export function readFilePreviewCut(path: string, limit: number): { text: string; cut: boolean } {
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.allocUnsafe(limit);
      const n = readSync(fd, buf, 0, limit, 0);
      return { text: buf.subarray(0, n).toString("utf8"), cut: n >= limit };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { text: "", cut: false };
  }
}

/** First up-to-`limit` bytes of a file as a preview string (bounded read, never a slurp). */
export function readFilePreview(path: string, limit: number): string {
  return readFilePreviewCut(path, limit).text;
}

/** Append a source file's bytes into an open fd in bounded chunks (never a slurp). */
function copyFileBytes(destFd: number, srcPath: string | undefined): void {
  if (!srcPath) return;
  let src: number;
  try {
    src = openSync(srcPath, "r");
  } catch {
    return;
  }
  try {
    const buf = Buffer.alloc(64 * 1024);
    let n = readSync(src, buf, 0, buf.length, null);
    while (n > 0) {
      writeSync(destFd, buf, 0, n);
      n = readSync(src, buf, 0, buf.length, null);
    }
  } finally {
    closeSync(src);
  }
}

/**
 * The async-handle registry: deferred call results keyed by an internal id, plus
 * the recover-merge sequence counter. A handle is created pending (`create`) or
 * already-resolved (`createResolved`), probed by id (`is` / `refOf`), and forced
 * to its `StepResult` once and cached (`resolve`). `mergeFailure` builds the
 * on-disk byte source a `recover`/`catch` handle points at.
 */
export class OutputHandles {
  private readonly registry = new Map<string, AsyncHandle>();
  private idCounter = 0;
  private mergeCounter = 0;

  /** Register a pending output handle and return its internal registry id. */
  create(ref: string, promise: Promise<StepResult>): string {
    this.idCounter += 1;
    const id = `${HANDLE_PREFIX}${this.idCounter}`;
    this.registry.set(id, { ref, promise });
    return id;
  }

  /**
   * Register an already-resolved output handle (no pending promise). Used for a
   * `recover`/`catch` binding: the failed step's capture becomes a status-0
   * handle so `${failure}` slurps its CONTENTS and `stdin failure ->` streams
   * the file — never a run-dir path.
   */
  createResolved(ref: string, result: StepResult): string {
    this.idCounter += 1;
    const id = `${HANDLE_PREFIX}${this.idCounter}`;
    this.registry.set(id, { ref, promise: Promise.resolve(result), resolved: result });
    return id;
  }

  /** True when `id` names a live handle in the registry. */
  is(id: string): boolean {
    return this.registry.has(id);
  }

  /** The source ref a handle was created for (for the aggregate async error text). */
  refOf(id: string): string | undefined {
    return this.registry.get(id)?.ref;
  }

  /** Resolve a handle to its StepResult. Caches the result for subsequent reads. */
  async resolve(id: string): Promise<StepResult> {
    const handle = this.registry.get(id);
    if (!handle) {
      return { status: 1, output: "", error: formatInvalidAsyncHandleError(id) };
    }
    if (handle.resolved) return handle.resolved;
    const result = await handle.promise;
    handle.resolved = result;
    return result;
  }

  /**
   * Merge the failed step's stdout then stderr into one on-disk capture under
   * `runDir` and return its path — the byte source for a `recover` / `catch`
   * handle. The handle is a single stream (stdout followed by stderr), so a
   * force site slurps the merged contents and `stdin failure -> script()`
   * streams them. The two captures are concatenated on disk in bounded chunks
   * and never slurped into one JS string, so a multi-megabyte failure stays out
   * of the heap. The `.merged` name is deliberately not `.out`, so the recovery
   * body never binds a `.jaiph/runs/…/NNNNNN-*.out` path.
   */
  mergeFailure(runDir: string, stdoutFile: string | undefined, errFile: string | undefined): string {
    this.mergeCounter += 1;
    const seq = String(this.mergeCounter).padStart(6, "0");
    const mergedFile = join(runDir, `${seq}-recover.merged`);
    const dest = openSync(mergedFile, "w");
    try {
      copyFileBytes(dest, stdoutFile);
      copyFileBytes(dest, errFile);
    } finally {
      closeSync(dest);
    }
    return mergedFile;
  }
}
