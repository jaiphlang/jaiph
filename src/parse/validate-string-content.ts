/**
 * Locate and parse inline `${greet()}` captures in string content.
 *
 * This lives in the parse layer because it needs `parseCallRef` (a parse
 * primitive) to interpret inline captures. Compile-time callers reach it
 * through the parse public entry (`src/parser.ts`); the runtime reaches it
 * through the runtime graph. The strict `${…}` interpolation syntax check (every
 * `${` must be a valid interpolation, `\$` is the escape for a literal `$`)
 * lives in `interpolation-check.ts` so the call-argument parser can reuse it
 * without the import cycle `parseCallRef` would form.
 */

import { parseCallRef } from "./call-args";
import type { Arg } from "../types";

const INLINE_CAPTURE_RE = /\$\{([A-Za-z_][A-Za-z0-9_.]*\s*\([^}]*\))\}/g;

export interface InlineCapture {
  ref: string;
  args?: Arg[];
}

/**
 * One inline `${ref(args)}` capture located in string content, with its span
 * and parsed call. `ref` is null when the body is not a valid call ref (the
 * validator reports it; the runtime skips it).
 */
export interface InlineCaptureMatch {
  /** Offset of the whole `${…}` match in the scanned content. */
  index: number;
  /** Length of the whole `${…}` match. */
  length: number;
  /** The capture body inside `${…}`, trimmed. */
  body: string;
  /** Parsed call ref, or null when `body` is not a valid call. */
  ref: string | null;
  args?: Arg[];
}

/**
 * The single inline-capture scanner: find every `${ref(args)}` in `content` and
 * parse each with `parseCallRef`. One definition behind the compiler validator
 * and the runtime, so both agree on what is a capture and how its call parses.
 * An escaped `\${ref()}` is literal text, not a capture, so it is skipped.
 */
export function scanInlineCaptures(content: string): InlineCaptureMatch[] {
  const matches: InlineCaptureMatch[] = [];
  const re = new RegExp(INLINE_CAPTURE_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m.index > 0 && content[m.index - 1] === "\\") continue; // `\${…}` is literal.
    const body = m[1]!.trim();
    const call = parseCallRef(body);
    matches.push({
      index: m.index,
      length: m[0].length,
      body,
      ref: call ? call.ref : null,
      ...(call?.args ? { args: call.args } : {}),
    });
  }
  return matches;
}

/** Extract inline call captures `${ref(args)}` from string content (unquoted). */
export function extractInlineCaptures(content: string): InlineCapture[] {
  return scanInlineCaptures(content)
    .filter((c) => c.ref !== null)
    .map((c) => ({ ref: c.ref!, args: c.args }));
}

// Re-exported so the parse public entry surfaces the interpolation check from
// one module alongside the capture scanners.
export { validateInterpolation } from "./interpolation-check";
