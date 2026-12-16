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
import { matchLeadingJoinPath } from "../field-path";
import type { Arg } from "../types";

const INLINE_CAPTURE_RE = /\$\{([A-Za-z_][A-Za-z0-9_.]*\s*\([^}]*\))\}/g;

/** Why a `.join` / `.split` separator holding `"` is rejected inside `${…}` (and values read as one). */
const QUOTE_SEP_PROBLEM =
  'a separator containing a double quote is not supported here; bind it to a const first (const dq = "\\"") and pass the name: .split(dq) / .join(dq)';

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
  /** Why `ref` is null, when more specific than "not a valid call". */
  problem?: string;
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
    // `${xs.join(sep)}` is an array join (a field-path reference), not a managed
    // call capture; the interpolator / record walker resolves it, so skip it here.
    // A `"""` body stores its separator quotes escaped (`\"`); decode them for the
    // shape check so a join inside a triple-quoted string is recognised too.
    const probe = body.replace(/\\"/g, '"');
    if (matchLeadingJoinPath(probe) === probe) continue;
    // A `.join` / `.split` path that only matches as written has a `\"` in its
    // quoted separator; string text is `\"`-decoded before interpolation, so that
    // separator cannot survive. Not a call: report it as the separator problem.
    if (matchLeadingJoinPath(body) === body) {
      matches.push({ index: m.index, length: m[0].length, body, ref: null, problem: QUOTE_SEP_PROBLEM });
      continue;
    }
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
// Re-exported through this one module so the parse public entry adds no extra
// dependency for the `${[ … ]}` comprehension-interpolation scanner / parser.
export { scanStringComprehensions } from "./comprehension";
export { parseStringComprehension } from "./string-comprehension";
export type { StringComprehensionMatch } from "./comprehension";
export type { ParsedStringComprehension, StringComprehensionSuffix } from "./string-comprehension";
