import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  type Dirent,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, resolve, sep } from "node:path";

/** A run's durable journal file name, under its run directory. */
export const RUN_SUMMARY = "run_summary.jsonl";

/**
 * A published artifact: a regular file under a run's `artifacts/` directory,
 * described by its path relative to that directory (POSIX-style `/` separators),
 * byte size, and last-modified time.
 */
export interface ArtifactEntry {
  path: string;
  size: number;
  mtime: string;
}

/**
 * List every regular file under `<runDir>/artifacts/` (recursively), newest
 * paths sorted lexicographically, `[]` when the directory is absent or empty.
 *
 * Symlinks are skipped: `withFileTypes` reports the entry's own type (an
 * `lstat`, never following the link), so a symlink is neither listed as a file
 * nor descended into as a directory. Only the durable `artifacts/` tree is
 * walked — the raw `%06d-*.out`/`.err` capture files live in the run-dir root
 * and are never reached by this function.
 */
export function listArtifacts(runDir: string): ArtifactEntry[] {
  const root = join(runDir, "artifacts");
  const out: ArtifactEntry[] = [];
  const walk = (dir: string, prefix: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const abs = join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        try {
          const st = statSync(abs);
          out.push({ path: rel, size: st.size, mtime: st.mtime.toISOString() });
        } catch {
          // File vanished between readdir and stat; skip it.
        }
      }
      // Symlinks and other node types are intentionally ignored.
    }
  };
  walk(root, "");
  return out;
}

/**
 * Resolve a requested artifact sub-path against `<runDir>/artifacts/`,
 * traversal-proof, returning the absolute real path of a contained regular file
 * or `null` if the request escapes the artifacts directory in any way.
 *
 * Three independent guards, checked before the file is ever read:
 * 1. Empty / NUL-bearing requests are rejected outright.
 * 2. Lexical containment: `resolve()` collapses `..` and absolute paths, then
 *    the result must sit strictly under the artifacts dir.
 * 3. Symlink containment: `realpathSync` resolves every symlink on the way, and
 *    the real target must still sit under the real artifacts dir — a symlink
 *    inside `artifacts/` pointing outside is rejected without reading its target.
 */
export function resolveArtifactPath(runDir: string, requested: string): string | null {
  if (requested.length === 0 || requested.includes("\0")) return null;
  const artifactsDir = join(runDir, "artifacts");
  const candidate = resolve(artifactsDir, requested);
  if (candidate !== artifactsDir && !candidate.startsWith(artifactsDir + sep)) return null;
  if (!existsSync(candidate)) return null;
  let realArtifacts: string;
  let realCandidate: string;
  try {
    realArtifacts = realpathSync(artifactsDir);
    realCandidate = realpathSync(candidate);
  } catch {
    return null;
  }
  if (realCandidate !== realArtifacts && !realCandidate.startsWith(realArtifacts + sep)) return null;
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(realCandidate);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  return realCandidate;
}

/** An opened artifact: a read descriptor plus the size + display name `fstat` reported for it. */
export interface OpenArtifact {
  /** Read-only descriptor; the caller owns it and must close it (the download stream does on end). */
  fd: number;
  /** Byte size from `fstat` on the descriptor — never a second path-based `stat`. */
  size: number;
  /** Basename of the resolved file, for the download's `Content-Disposition`. */
  name: string;
}

/**
 * Resolve and open a requested artifact in one step, closing the check→open
 * TOCTOU window. After {@link resolveArtifactPath}'s traversal + symlink
 * containment checks pass, the file is opened once with `O_NOFOLLOW` (where the
 * platform defines it), so the final path component cannot be swapped for a
 * symlink after the check; size and regular-file type are then read from the
 * descriptor with `fstat`, never from a second path `stat` that could resolve to
 * a different inode. Returns `null` (leaking no descriptor) when the request
 * escapes the artifacts dir, the final component became a symlink (`ELOOP`), the
 * file vanished, or the target is not a regular file.
 *
 * `beforeOpen` is a test-only seam fired between resolve and open to exercise the
 * swap race; production callers omit it.
 */
export function openArtifact(
  runDir: string,
  requested: string,
  beforeOpen?: (resolved: string) => void,
): OpenArtifact | null {
  const abs = resolveArtifactPath(runDir, requested);
  if (abs === null) return null;
  beforeOpen?.(abs);
  let fd: number;
  try {
    fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null; // Vanished, or the final component is now a symlink (ELOOP).
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      closeSync(fd);
      return null;
    }
    return { fd, size: st.size, name: basename(abs) };
  } catch {
    closeSync(fd);
    return null;
  }
}

/** The response-body sink an SSE stream writes to; decoupled from `node:http`. */
export interface StreamTarget {
  /**
   * Queue a chunk. Returns `false` when the socket's write buffer is full (a
   * slow or non-reading client) — the follower stops reading more of the journal
   * and awaits {@link drain} before continuing, so an unread stream can never make
   * the server buffer the whole file. `true` means keep going.
   */
  write(chunk: string): boolean;
  /** Resolves once the socket is ready for more writes after a `false` from {@link write}. */
  drain(): Promise<void>;
  readonly aborted: boolean;
  onAbort(cb: () => void): void;
}

/** The keyed-journal verdict a boundary reports; mirrors `verifyRunJournal`. */
export interface JournalIntegrity {
  verified: boolean;
  ok: boolean;
  error?: string;
}

/** Inputs to the SSE follower — injectable so it is unit-testable without a socket. */
export interface SseEventsOptions {
  /** Re-resolves the run dir each poll (it may appear after the run starts). */
  resolveRunDir: () => string | null;
  /** True once the server's registry has marked the run terminal. */
  isTerminal: () => boolean;
  /**
   * Verify the run's keyed journal, called once the run is terminal (the key is
   * persisted by then). Omitted by unit tests that only exercise framing; when
   * present, a `verified && !ok` verdict — or a verified journal whose bytes no
   * longer match what this follower delivered — ends the stream with
   * `event: error` (`E_TAMPERED`) instead of `event: end`.
   */
  verify?: () => JournalIntegrity;
  /** File-follow poll interval (ms). */
  pollMs: number;
  /** Keep-alive comment cadence (ms). */
  keepAliveMs: number;
}

/**
 * SHA-256 (lowercase hex) over a journal's complete-line bytes — every byte up
 * to and including the last newline, which is exactly the content an honest
 * follower delivers (it withholds a partial trailing line). Comparing this
 * against the running digest of the bytes actually streamed closes the
 * append-then-truncate window: a line appended during the run and truncated
 * away before it ends leaves a journal that verifies, yet the follower already
 * delivered the forged line, so the two digests diverge. `null` when the
 * journal is unreadable.
 */
export function digestDeliveredJournal(dir: string): string | null {
  if (dir.includes("\0")) return null;
  let buf: Buffer;
  try {
    buf = readFileSync(join(resolve(dir), RUN_SUMMARY));
  } catch {
    return null;
  }
  const lastNl = buf.lastIndexOf(0x0a);
  const complete = lastNl === -1 ? Buffer.alloc(0) : buf.subarray(0, lastNl + 1);
  return createHash("sha256").update(complete).digest("hex");
}

/** Upper bound on one follower read, so neither a single `readSync` nor the
 * in-memory copy of appended bytes ever exceeds this — a 50 MB journal is drained
 * in 64 KB chunks, not loaded whole. */
export const JOURNAL_CHUNK_BYTES = 64 * 1024;

/**
 * Incremental reader over an append-only journal: an open file descriptor plus
 * a byte offset, so each poll reads only the bytes appended since the previous
 * one — bytes before the current offset are never read again, and no call loads
 * the whole file. Each call reads at most {@link JOURNAL_CHUNK_BYTES}; a caller
 * that needs to catch up on a large backlog loops until the result is empty.
 * Bytes after the last newline (a partial line still being written) are buffered
 * in memory and completed on a later call, never re-read from disk.
 */
export interface JournalFollower {
  /**
   * Complete lines from the next bounded chunk of `<dir>/run_summary.jsonl`.
   * An empty result means caught up (no appended bytes, or only a partial line
   * buffered); otherwise more chunks may remain, so loop until it returns empty.
   */
  readNewLines(dir: string): string[];
  close(): void;
}

export function createJournalFollower(): JournalFollower {
  let fd: number | null = null;
  let offset = 0;
  let tail = Buffer.alloc(0);
  return {
    readNewLines(dir: string): string[] {
      if (dir.includes("\0")) return [];
      const file = join(resolve(dir), RUN_SUMMARY);
      if (fd === null) {
        try {
          fd = openSync(file, "r");
        } catch {
          return []; // The journal may not exist yet; try again next poll.
        }
      }
      let size: number;
      try {
        size = fstatSync(fd).size;
      } catch {
        return [];
      }
      if (size <= offset) return [];
      // Read at most one bounded chunk per call — never `size - offset`, which on
      // the first poll of a large journal would allocate and read the whole file.
      const toRead = Math.min(size - offset, JOURNAL_CHUNK_BYTES);
      const appended = Buffer.alloc(toRead);
      let read = 0;
      try {
        while (read < appended.length) {
          const n = readSync(fd, appended, read, appended.length - read, offset + read);
          if (n === 0) break;
          read += n;
        }
      } catch {
        return [];
      }
      offset += read;
      const buf = tail.length > 0 ? Buffer.concat([tail, appended.subarray(0, read)]) : appended.subarray(0, read);
      const lastNl = buf.lastIndexOf(0x0a);
      if (lastNl === -1) {
        tail = Buffer.from(buf);
        return [];
      }
      // Copy the partial tail out so the full appended buffer can be collected.
      tail = Buffer.from(buf.subarray(lastNl + 1));
      const complete = buf.toString("utf8", 0, lastNl);
      return complete.length > 0 ? complete.split("\n") : [];
    },
    close(): void {
      if (fd === null) return;
      try {
        closeSync(fd);
      } catch {
        // Already closed; nothing to release.
      }
      fd = null;
    },
  };
}

/**
 * SSE follower for a run's durable journal. Replays every existing line as
 * `data: <raw json line>`, follows the file as it appends (polling every
 * `pollMs` through a {@link JournalFollower}, so each poll reads only the new
 * bytes), keeps proxies from idling the connection out with a `:ka` comment
 * every `keepAliveMs`, and closes once the run is terminal — so it works
 * identically for a still-running run and an already-terminal one (full replay +
 * immediate end).
 *
 * At terminal the stream is verified (when `opts.verify` is supplied), matching
 * the ndjson snapshot path: a keyed journal that fails its chain, or one whose
 * verified bytes diverge from what this follower already delivered (an
 * append-then-truncate during the run), closes with `event: error` carrying
 * `E_TAMPERED` instead of `event: end`.
 *
 * The journal is streamed verbatim: the credential redaction already applied by
 * `RuntimeEventEmitter` is the redaction guarantee, and the raw `%06d-*.out`/
 * `.err` capture files are never opened here.
 */
export async function streamRunEventsSse(target: StreamTarget, opts: SseEventsOptions): Promise<void> {
  const follower = createJournalFollower();
  // Running digest of exactly the journal bytes delivered to the client, each
  // line reconstructed as `<line>\n` — compared at terminal against the verified
  // journal to catch a forged line delivered live then truncated away.
  const delivered = createHash("sha256");
  let lastKeepAlive = Date.now();
  // Drain the journal in bounded chunks, honoring backpressure: when `write`
  // reports a full socket buffer, stop reading more of the file until the client
  // has drained what is already queued — so a slow reader cannot force the whole
  // journal into memory.
  const flush = async (): Promise<void> => {
    const dir = opts.resolveRunDir();
    if (!dir) return;
    for (;;) {
      if (target.aborted) return;
      const lines = follower.readNewLines(dir);
      if (lines.length === 0) return; // Caught up (or only a partial line buffered).
      let ready = true;
      for (const line of lines) {
        delivered.update(`${line}\n`, "utf8");
        ready = target.write(`data: ${line}\n\n`);
        if (target.aborted) return;
      }
      if (!ready) await target.drain();
    }
  };
  try {
    for (;;) {
      if (target.aborted) return;
      await flush();
      if (opts.isTerminal()) {
        // A final line (e.g. RUN_END) may have landed between the read above
        // and the registry marking the run terminal; flush once more so the
        // stream is complete before closing.
        await flush();
        if (target.aborted) return;
        const tamper = terminalTamper(opts, delivered.digest("hex"));
        if (tamper) {
          target.write(`event: error\ndata: ${JSON.stringify({ code: "E_TAMPERED", message: tamper })}\n\n`);
          return;
        }
        target.write("event: end\ndata: {}\n\n");
        return;
      }
      if (Date.now() - lastKeepAlive >= opts.keepAliveMs) {
        target.write(":ka\n\n");
        lastKeepAlive = Date.now();
      }
      await sleep(opts.pollMs, target);
    }
  } finally {
    follower.close();
  }
}

/**
 * At terminal, decide whether the stream must close with `event: error` rather
 * than `event: end`. Returns the tamper message, or `null` when the stream is
 * clean (or unverifiable). With no `verify` injected (framing-only callers) the
 * stream always ends cleanly. Two failures, mirroring the ndjson snapshot's
 * hard-fail plus the live-follow addition:
 *  1. A keyed journal whose chain does not verify (`verified && !ok`).
 *  2. A verified journal whose bytes no longer match what this follower
 *     delivered — a line appended live then truncated away before the run ended.
 */
function terminalTamper(opts: SseEventsOptions, deliveredDigest: string): string | null {
  if (!opts.verify) return null;
  const integrity = opts.verify();
  if (integrity.verified && !integrity.ok) {
    return `run journal failed integrity verification: ${integrity.error ?? "chain did not verify"}`;
  }
  if (integrity.verified && integrity.ok) {
    const dir = opts.resolveRunDir();
    const finalDigest = dir ? digestDeliveredJournal(dir) : null;
    if (finalDigest === null || finalDigest !== deliveredDigest) {
      return "streamed journal bytes diverged from the verified journal (forged line delivered then truncated)";
    }
  }
  return null;
}

/** Sleep `ms`, resolving early if the client disconnects. */
function sleep(ms: number, target: StreamTarget): Promise<void> {
  return new Promise((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms);
    target.onAbort(() => {
      clearTimeout(timer);
      resolveSleep();
    });
  });
}
