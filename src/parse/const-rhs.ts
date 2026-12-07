import type { Expr, DefRef } from "../types";
import { createTrivia, type Trivia } from "./trivia";
import { fail, interpolationSkipLength, matchLeadingJoinPath, rejectTrailingContent } from "./core";
import { parseCallRefMultiline, parseCallRef, coalesceFromText } from "./call-args";
import { dedentTripleQuotedBody, readTripleQuoteBlock, tripleQuoteBodyToRaw, validateInterpolation } from "./triple-quote";
import { parseAnonymousInlineScript, startsScript } from "./inline-script";
import type { BodyCursor } from "./body-cursor";
import { parsePromptStep } from "./prompt";
import { parseMatchAfterKeyword } from "./match";
import {
  bareIdentifierToQuotedString,
  dottedReturnToQuotedString,
  isBareDottedIdentifierReturn,
  isBareIdentifierReturn,
} from "./workflow-return-dotted";

/**
 * Reject P10 disallowed forms: command substitution and bash string ops in const RHS.
 */
export function validateConstBashExpr(filePath: string, expr: string, lineNo: number, col: number): void {
  const t = expr.trim();
  if (t.length === 0) {
    fail(filePath, "const value cannot be empty", lineNo, col);
  }
  if (/\$\(/.test(t)) {
    fail(
      filePath,
      'const value cannot use command substitution "$(...)"; use a script and const name = ref()',
      lineNo,
      col,
    );
  }
  if (/\$\{[^}]*%%/.test(t)) {
    fail(filePath, "const value cannot use ${var%%...} expansion; use a script", lineNo, col);
  }
  if (/\$\{[^}]*\/\//.test(t)) {
    fail(filePath, "const value cannot use ${var//...} expansion; use a script", lineNo, col);
  }
  if (/\$\{#/.test(t)) {
    fail(filePath, "const value cannot use ${#var}; use a script", lineNo, col);
  }
  if (/\$\{[a-zA-Z_][a-zA-Z0-9_]*:[-+=?]/.test(t)) {
    fail(
      filePath,
      "shell fallback syntax (e.g. ${var:-default}) is not supported; use conditional logic or named params instead",
      lineNo,
      col,
    );
  }
}

/**
 * Parse RHS after `const name = ` (trimmed) on the line at `at`.
 * Returns an `Expr` node — the typed value-form that replaces the legacy
 * `ConstRhs` union — and the position after the value's last line.
 */
export function parseConstRhs(
  cursor: BodyCursor,
  at: number,
  rhs: string,
  lineNo: number,
  col: number,
  constName: string,
  trivia: Trivia = createTrivia(),
): { value: Expr; next: number } {
  const filePath = cursor.filePath;
  const head = rhs.trimStart();
  if (head.startsWith("prompt ")) {
    const promptCol = cursor.firstCol(at, "prompt");
    const promptArg = head.slice("prompt".length).trimStart();
    const result = parsePromptStep(cursor, at, promptArg, promptCol, constName, trivia);
    const st = result.step;
    if (st.type !== "exec" || st.body.kind !== "prompt" || st.captureName !== constName) {
      fail(filePath, "const ... = prompt internal parse error", lineNo, col);
    }
    const promptBody = st.body;
    if (promptBody.kind !== "prompt") {
      fail(filePath, "const ... = prompt internal parse error", lineNo, col);
    }
    const promptTrivia = trivia.getNode(st);
    if (promptTrivia) {
      trivia.setNode(promptBody, {
        ...(promptTrivia.bodyKind ? { bodyKind: promptTrivia.bodyKind } : {}),
        ...(promptTrivia.bodyIdentifier ? { bodyIdentifier: promptTrivia.bodyIdentifier } : {}),
        ...(promptTrivia.rawBody !== undefined ? { rawBody: promptTrivia.rawBody } : {}),
      });
    }
    return { value: promptBody, next: result.next };
  }
  if (head.startsWith("run ") && !/^run\s*\(/.test(head)) {
    fail(filePath, "'run' is not a keyword; capture the call directly: const name = ref(args)", lineNo, col);
  }
  if (head.startsWith("ensure ")) {
    fail(filePath, "'ensure' is not a keyword; capture the call directly: const name = ref(args)", lineNo, col);
  }
  if (head === "await" || /^await\s/.test(head)) {
    fail(filePath, '"await" is not a keyword; call the def directly: name(...)', lineNo, col);
  }
  // const x = async ref() — async capture returning a handle
  if (head === "async" || head.startsWith("async ")) {
    const asyncRest = head === "async" ? "" : head.slice("async ".length).trim();
    if (startsScript(filePath, asyncRest)) {
      fail(filePath, "async is not supported with inline scripts", lineNo, col);
    }
    const call = parseCallRef(asyncRest);
    if (!call) {
      fail(filePath, "const ... = async must target a valid reference", lineNo, col);
    }
    rejectTrailingContent(filePath, lineNo, "async", call.rest);
    const callee: DefRef = { value: call.ref, loc: { line: lineNo, col } };
    return {
      value: { kind: "call", callee, args: call.args, async: true },
      next: cursor.next(at),
    };
  }
  // const x = 'body'(args) — inline script
  if (startsScript(filePath, head)) {
    const result = parseAnonymousInlineScript(cursor, at, head, lineNo, col);
    const value: Expr = {
      kind: "inline_script",
      body: result.body,
      ...(result.lang ? { lang: result.lang } : {}),
      args: result.args,
    };
    trivia.setNode(value, { scriptBodyKind: result.fenced ? "fenced" : "oneline" });
    return { value, next: result.next };
  }
  // const name = match var { ... }  (compact one-line or multiline `{` opener)
  if (head.startsWith("match ") || head === "match") {
    const after = head === "match" ? "" : head.slice("match ".length);
    const { expr, next } = parseMatchAfterKeyword(cursor, at, after, { line: lineNo, col });
    return { value: { kind: "match", match: expr }, next };
  }
  // const name = """..."""
  if (head.startsWith('"""')) {
    const { body, next, closeLine, afterClose, rawBody, bodyLine } = readTripleQuoteBlock(cursor, at, head);
    if (afterClose) fail(filePath, 'unexpected content after closing """', closeLine);
    validateInterpolation(rawBody, filePath, bodyLine, 1, "const");
    const value: Expr = { kind: "literal", raw: tripleQuoteBodyToRaw(dedentTripleQuotedBody(body)) };
    trivia.setNode(value, { tripleQuoted: true, rawBody: body });
    return { value, next };
  }
  // const name = "…" — a single-line string literal. Validate its interpolation
  // (and reject trailing text) before the bare-value shell checks so a `${…}` /
  // `$(` inside the string reports at its own column with the `\$` escape hint.
  if (head.startsWith('"')) {
    const end = closingQuoteIndex(head);
    if (end !== -1) {
      const after = head.slice(end + 1);
      if (after.trim().length > 0) {
        const offset = end + 1 + (after.length - after.trimStart().length);
        fail(
          filePath,
          'unexpected content after string; use "${name}" interpolation to build strings',
          lineNo,
          col + offset,
        );
      }
      const headCol = col + (rhs.length - head.length);
      validateInterpolation(head.slice(1, end), filePath, lineNo, headCol + 1, "const");
      return { value: { kind: "literal", raw: head }, next: cursor.next(at) };
    }
  }
  // const x = xs.join(sep) [?? default] — an array join is a field-path value, not
  // a managed call. Intercept before the `(`-triggered call dispatch so `xs.join` is
  // not read as a call ref. Round-trips bare (`bareSource`), like `return xs.join`.
  const joinPath = matchLeadingJoinPath(head);
  if (joinPath !== null) {
    const headCol = col + (rhs.length - head.length);
    const co = coalesceFromText(head, filePath, lineNo, headCol);
    if (co) {
      return { value: { kind: "coalesce", coalesce: co }, next: cursor.next(at) };
    }
    validateConstBashExpr(filePath, head, lineNo, col);
    const value: Expr = { kind: "literal", raw: dottedReturnToQuotedString(head) };
    trivia.setNode(value, { bareSource: head.trim() });
    return { value, next: cursor.next(at) };
  }
  // const x = ref(args) — managed call
  const call = head.includes("(") ? parseCallRefMultiline(cursor, at, head) : null;
  if (call) {
    rejectTrailingContent(filePath, lineNo, "const", call.rest);
    const callee: DefRef = { value: call.ref, loc: { line: lineNo, col } };
    return {
      value: { kind: "call", callee, args: call.args },
      next: call.next,
    };
  }
  // `const x = <optional source> ?? <default>` (optional values): a top-level `??`
  // on a plain value RHS. Checked after the keyword / string / call dispatches so a
  // `??` inside a `match` subject or a string is handled there, not here.
  const headCol = col + (rhs.length - head.length);
  const coalesce = coalesceFromText(head, filePath, lineNo, headCol);
  if (coalesce) {
    return { value: { kind: "coalesce", coalesce }, next: cursor.next(at) };
  }
  validateConstBashExpr(filePath, head, lineNo, col);
  // Bare identifier / dotted / indexed path desugars to an interpolated literal
  // (`const v = r.list[0]` → `"${r.list[0]}"`; typing is the validator's).
  if (isBareDottedIdentifierReturn(head)) {
    return { value: { kind: "literal", raw: dottedReturnToQuotedString(head) }, next: cursor.next(at) };
  }
  if (isBareIdentifierReturn(head)) {
    return { value: { kind: "literal", raw: bareIdentifierToQuotedString(head) }, next: cursor.next(at) };
  }
  // A bare number token is stored verbatim.
  if (/^-?\d+(?:\.\d+)?$/.test(head)) {
    return { value: { kind: "literal", raw: head }, next: cursor.next(at) };
  }
  // Anything else — whitespace, an operator, a redirect — is an expression, not
  // a const value. Point at the first character past the leading bare token.
  const lead = /^[A-Za-z0-9_.]*/.exec(head)![0];
  const rest = head.slice(lead.length);
  const offset = lead.length + (rest.length - rest.trimStart().length);
  fail(
    filePath,
    "invalid const value; expected a string, number, call, prompt, match, or script",
    lineNo,
    col + offset,
  );
}

/**
 * Index of the closing `"` of a leading `"…"` string in `s`, honoring `\"` and
 * skipping any `${…}` interpolation (a coalesce / join / comprehension) whose
 * nested `"` must not close the string, or -1. Uses the same interpolation-skip
 * rule as the lexer so a `const` string ends where the tokenizer says it does.
 */
function closingQuoteIndex(s: string): number {
  for (let i = 1; i < s.length; i += 1) {
    if (s[i] === "\\") {
      i += 1;
      continue;
    }
    if (s[i] === "$" && s[i + 1] === "{") {
      const skip = interpolationSkipLength(s, i, s.length);
      if (skip > 0) {
        i += skip - 1;
        continue;
      }
    }
    if (s[i] === '"') return i;
  }
  return -1;
}
