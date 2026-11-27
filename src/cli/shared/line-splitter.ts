/**
 * Split a byte/char stream into lines for the one place both host-run readers
 * need it: interactive `jaiph run` (stderr → event parser) and the workflow-call
 * executor (stderr → event parser + capture). A `\r?\n` terminates a line; a
 * trailing `\r` is stripped.
 *
 * The in-progress buffer is bounded by `maxLineLen`. A producer the caller does
 * not control (a stuck child, a backend dumping a megabyte with no newline) could
 * otherwise grow the splitter's buffer without limit. When the un-terminated
 * buffer reaches the cap, the capped prefix is emitted as one line and the rest
 * of that over-long line is dropped until its newline arrives, so memory stays
 * bounded. Lines shorter than the cap are delivered unchanged, byte-for-byte as
 * before — only the pathological no-newline case is affected.
 */
export interface LineSplitter {
  /** Feed a decoded chunk; emits `onLine` for each completed line. */
  push(chunk: string): void;
  /** Emit any trailing partial line (no newline at stream end). */
  flush(): void;
  /** Bytes currently buffered (for tests asserting the cap holds). */
  pending(): number;
}

/** Default in-progress buffer cap: 1 MiB is far above any real log line. */
export const DEFAULT_MAX_LINE_LEN = 1024 * 1024;

export function createLineSplitter(
  onLine: (line: string) => void,
  maxLineLen: number = DEFAULT_MAX_LINE_LEN,
): LineSplitter {
  let buf = "";
  // True while we drop the tail of an over-long line until its newline arrives,
  // so one pathological line cannot splinter into many bogus "lines".
  let discarding = false;

  const emitTerminatedLines = (): void => {
    let idx = buf.indexOf("\n");
    while (idx !== -1) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (discarding) {
        // This newline closes the over-long line whose prefix we already emitted.
        discarding = false;
      } else {
        onLine(raw.replace(/\r$/, ""));
      }
      idx = buf.indexOf("\n");
    }
  };

  return {
    push(chunk: string): void {
      buf += chunk;
      emitTerminatedLines();
      // After consuming every newline, a buffer still over the cap is one
      // un-terminated over-long line: surface its capped prefix once, then drop
      // the rest until its newline arrives. Keeps both the retained buffer and
      // every emitted line bounded by the cap.
      if (buf.length > maxLineLen) {
        if (!discarding) onLine(buf.slice(0, maxLineLen));
        buf = "";
        discarding = true;
      }
    },
    flush(): void {
      if (buf.length > 0 && !discarding) onLine(buf.replace(/\r$/, ""));
      buf = "";
      discarding = false;
    },
    pending(): number {
      return buf.length;
    },
  };
}
