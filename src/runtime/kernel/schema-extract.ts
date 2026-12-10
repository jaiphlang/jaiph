// Extracting a JSON object from an agent's raw prompt response. Split out of
// `schema.ts` (analyzability line cap): this is the prompt-only, best-effort
// recovery of a `{ … }` object from text that may wrap it in prose or a fenced
// block. The strict script / entry paths never call it — they require exactly
// one JSON value. Re-exported from `schema.ts` so callers keep one import site.

import { filterTerminalText } from "./terminal-filter.js";

/** How many `{` start positions `extractJson` tries per line (the tail). Bounds
 *  the per-line work so a pathological line cannot make extraction quadratic. */
const MAX_OBJECT_STARTS = 64;

/**
 * Index just past the `}` that closes the `{` at `from`, ignoring braces inside
 * JSON string literals (`"…"` with backslash escapes); -1 if it never closes.
 */
function balancedObjectEnd(text: string, from: number): number {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Result of `extractJson`: on success the parsed object and the source slice it
 * came from; on failure a human diagnostic (never written to stderr here — the
 * caller routes it into the step's error / an emitted log, so untrusted model
 * text can never reach the runner's stderr and forge a `__JAIPH_EVENT__` line).
 */
export type ExtractResult =
  | { obj: Record<string, unknown>; source: string }
  | { obj: null; diagnostic: string };

/** Try to extract a JSON object from the raw prompt response using multiple strategies. */
export function extractJson(raw: string): ExtractResult {
  const lines = raw.split(/\n/).filter((l) => l.trim().length > 0);
  const lastLine = lines.length > 0 ? lines[lines.length - 1].trim() : "";
  const fence = "```";
  const fencedPattern = new RegExp(fence + "(?:json)?\\s*([\\s\\S]*?)" + fence, "gi");
  const fencedMatches = [...raw.matchAll(fencedPattern)];
  const fencedJson = fencedMatches.length > 0 ? String(fencedMatches[fencedMatches.length - 1][1] || "").trim() : "";
  const objectLine = [...lines].reverse().map((l) => l.trim()).find((l) => l.startsWith("{") && l.endsWith("}")) || "";
  const embeddedJson = (() => {
    for (const line of [...lines].reverse()) {
      const trimmed = line.trim();
      const startIdx = trimmed.indexOf("{");
      if (startIdx > 0) {
        const endIdx = trimmed.lastIndexOf("}");
        if (endIdx > startIdx) return trimmed.slice(startIdx, endIdx + 1);
      }
    }
    return "";
  })();
  // Scan lines from the end; on the first line holding a JSON object, take the
  // LONGEST object that parses. Prose before the answer can contain a small
  // parseable object (`{ }`, `{"a":1}`), and the answer itself can contain braces
  // inside string values, so: count braces outside JSON strings only, and prefer
  // the largest object on the line over the first one found.
  const balancedObject = (() => {
    for (const line of [...lines].reverse()) {
      const trimmed = line.trim();
      // Collect the `{` positions, but try only the LAST `MAX_OBJECT_STARTS` of
      // them. `balancedObjectEnd` scans to end-of-line for each start, so trying
      // every `{` on a line is O(n²): a prompt-injected reply of 1 MB of `{`
      // would take ~30 minutes and hang the run. The answer's opening `{` sits
      // near the line's end, so a bounded tail keeps real cases working while
      // making the worst case linear (a fixed number of end-anchored scans).
      const starts: number[] = [];
      for (let from = trimmed.indexOf("{"); from >= 0; from = trimmed.indexOf("{", from + 1)) starts.push(from);
      const tried = starts.length > MAX_OBJECT_STARTS ? starts.slice(-MAX_OBJECT_STARTS) : starts;
      let best = "";
      for (const from of tried) {
        const end = balancedObjectEnd(trimmed, from);
        if (end < 0 || end - from <= best.length) continue;
        const slice = trimmed.slice(from, end);
        try {
          const o = JSON.parse(slice);
          if (typeof o === "object" && o !== null && !Array.isArray(o)) best = slice;
        } catch { /* not JSON; try the next "{" */ }
      }
      if (best) return best;
    }
    return "";
  })();

  const candidates = [balancedObject, lastLine, fencedJson, objectLine, embeddedJson]
    .filter((v, i, arr) => v.length > 0 && arr.indexOf(v) === i);

  let parseError: Error | null = null;
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate) as unknown;
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        return { obj: obj as Record<string, unknown>, source: candidate };
      }
    } catch (e) {
      parseError = e as Error;
    }
  }

  if (parseError) {
    // Both the V8 parse-error message (it echoes the offending raw token) and
    // the last line carry untrusted model text. We still filter terminal
    // control sequences out of the diagnostic (defense in depth), but the key
    // guarantee is that it is RETURNED, not written to stderr: the caller
    // attaches it to the step's error (it travels JSON-encoded in `err_content`)
    // so model text can never reach the runner's stderr raw and forge an event.
    const lastLinePreview = `${lastLine.slice(0, 200)}${lastLine.length > 200 ? "..." : ""}`;
    const diagnostic =
      `prompt returned invalid JSON (parse error): ${filterTerminalText(parseError.message)}\n` +
      `Last line: ${filterTerminalText(lastLinePreview)}`;
    return { obj: null, diagnostic };
  }
  return { obj: null, diagnostic: "prompt returned invalid JSON: root must be an object" };
}
