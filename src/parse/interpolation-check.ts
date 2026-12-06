/**
 * Strict `${…}` interpolation checking for every orchestration string the
 * parser accepts (log / logerr / logwarn / fail, prompt bodies, return / const
 * strings, call arguments, send payloads, match-arm strings, config values).
 *
 * Rule: every `${` must start a valid interpolation —
 *   - `${name}`
 *   - `${name.field…}`
 *   - the inline managed call `${ref(args)}`
 * with no whitespace inside the braces. Anything else after `${` is `E_PARSE`
 * reported at the `${` column; indexing (`${r.list[0]}`) keeps its own message.
 * A bare `$name` / `$N` and `$( … )` command substitution are rejected too.
 *
 * `\$` is the escape for a literal `$`, so `\${HOME}` is the text `${HOME}` and
 * none of these checks fire on an escaped `$`. Script bodies are not covered;
 * bash keeps its own `$var` / `${arr[0]}` syntax.
 *
 * This module depends only on `core` / `errors` so the call-argument parser can
 * reuse it without the import cycle it would form through `parseCallRef`. The
 * stricter inline-call ref resolution (does the def exist) stays in the
 * validator; here a call-shaped `${ref(args)}` is accepted syntactically.
 */

import { jaiphError } from "../errors";
import { INDEXING_MESSAGE } from "./core";

/** `${name}` / `${name.field…}` — the simple braced reference form. */
const SIMPLE_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** A braced reference that indexes a field: `${r.list[` — iterate with `for`. */
const INDEXING_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\[/;
/** `${ref(args)}` inline managed call shape — a ref then a parenthesised list. */
const INLINE_CALL_RE = /^\$\{[A-Za-z_][A-Za-z0-9_.]*\s*\([^}]*\)\}/;

interface InterpIssue {
  /** Offset of the offending `$` within the scanned content. */
  offset: number;
  message: string;
}

/** The bare-interpolation message, suggesting the canonical form and the `\$` escape. */
function bareInterpolationMessage(context: string, name: string, numeric: boolean): string {
  const canonical = numeric ? "${arg" + name + "}" : "${" + name + "}";
  return `${context} cannot use bare interpolation; use ${canonical} instead of $${name}, or \\$ for a literal $`;
}

/** Classify a `${…}` that opens at `start` in `content`; null when it is valid. */
function classifyBrace(content: string, start: number): InterpIssue | null {
  // A valid inline managed call `${ref(args)}` (ref resolution is the validator's).
  if (INLINE_CALL_RE.test(content.slice(start))) return null;

  // The braces of a valid interpolation never span a newline; scan to the first
  // `}` on this line, treating a missing `}` as an invalid form.
  let j = start + 2;
  while (j < content.length && content[j] !== "}" && content[j] !== "\n") j += 1;
  const closed = content[j] === "}";
  const body = content.slice(start + 2, j);
  if (closed && SIMPLE_REF_RE.test(body)) return null;
  if (closed && INDEXING_REF_RE.test(body)) return { offset: start, message: INDEXING_MESSAGE };
  const shown = content.slice(start, closed ? j + 1 : j);
  return {
    offset: start,
    message: `invalid interpolation "${shown}"; write \\\${ for a literal \${`,
  };
}

/**
 * Scan `content` for the first interpolation error, honoring the `\$` escape.
 * Returns the issue (offset + message) or null when every `$` is valid or
 * literal.
 */
function scanInterpolation(content: string, context: string): InterpIssue | null {
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === "\\" && content[i + 1] === "$") {
      i += 1; // `\$` is a literal `$`; skip it.
      continue;
    }
    if (content[i] !== "$") continue;
    const next = content[i + 1];
    if (next === "(") {
      return {
        offset: i,
        message: `${context} cannot contain command substitution ($( ... )); use a script instead, or \\$ for a literal $`,
      };
    }
    if (next === "{") {
      const issue = classifyBrace(content, i);
      if (issue) return issue;
      continue;
    }
    const rest = content.slice(i);
    const num = /^\$([1-9][0-9]*)/.exec(rest);
    if (num) return { offset: i, message: bareInterpolationMessage(context, num[1]!, true) };
    const name = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
    if (name) return { offset: i, message: bareInterpolationMessage(context, name[1]!, false) };
    // A bare `$` before anything else is a literal dollar sign — allowed.
  }
  return null;
}

/**
 * Validate the interpolation of a string's inner content (verbatim source,
 * escapes intact). `(startLine, startCol)` is the source position of
 * `content[0]`; an error is reported at the exact line/column of the offending
 * `${` / `$`, mapped by walking the content (so a `"""` body reports the right
 * body line). `context` names the position for the bare / command-substitution
 * messages (`log`, `prompt`, `send`, …).
 */
export function validateInterpolation(
  content: string,
  filePath: string,
  startLine: number,
  startCol: number,
  context: string,
): void {
  const issue = scanInterpolation(content, context);
  if (!issue) return;
  let line = startLine;
  let col = startCol;
  for (let i = 0; i < issue.offset; i += 1) {
    if (content[i] === "\n") {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
  }
  throw jaiphError(filePath, line, col, "E_PARSE", issue.message);
}
