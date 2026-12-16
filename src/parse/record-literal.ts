// Record and array literal parsing (typed-records 5/11):
//   { field: value, … }   [ value, … ]
// Fields / elements are separated by `,` or newlines, a trailing separator is
// allowed, and literals nest to any depth. A field value is a data form (string,
// number, `true` / `false`, a bare or dotted reference, a nested literal) or —
// only where `allowProducing` is set (a `const` right-hand side or a `return`
// value) — a producing form (a call, an inline script, a prompt, or a `match`).
//
// The parser is cursor-based so each producing field delegates to the same
// sub-parser a `const` value would use (`parsePromptStep`, `parseMatchAfterKeyword`,
// `parseCallRefMultiline`, `parseAnonymousInlineScript`), keeping one grammar for
// "what can follow a `=`". Producing fields occupy their own line(s); the closing
// `}` / `]` sits on its own line, which is also how the formatter emits them.

import type { Expr, RecordLitField, SourceLoc } from "../types";
import { createTrivia, type Trivia } from "./trivia";
import { checkReservedFieldName, fail, interpolationSkipLength, matchLeadingJoinPath } from "./core";
import type { BodyCursor } from "./body-cursor";
import { parseCallRef, parseCallRefMultiline } from "./call-args";
import { parseAnonymousInlineScript, startsScript } from "./inline-script";
import { parsePromptStep } from "./prompt";
import { parseMatchAfterKeyword } from "./match";
import { literalCoalesceAt, parseComprehensionTail } from "./comprehension";
import { dedentTripleQuotedBody, readTripleQuoteBlock, tripleQuoteBodyToRaw, validateInterpolation } from "./triple-quote";

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*/;
const DOTTED_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/;
const NUMBER_RE = /^-?\d+(?:\.\d+)?/;
const CALL_HEAD_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?\s*\(/;

/** A record/array literal plus the position after its closing line and the text left on it. */
export interface LiteralResult {
  value: Expr;
  next: number;
  rest: string;
}

export interface LiteralOpts {
  /** Producing field values (call / prompt / inline script / match) are allowed. */
  allowProducing: boolean;
  /** The `E_PARSE` message for a producing value when `allowProducing` is off. */
  dataOnlyMessage?: string;
}

const PRODUCING_IN_DATA_MSG = "bind the call to a const first; calls cannot be nested inside call arguments";

/** A cursor into the literal: `line` is the current line text, `pos` the 0-based column index. */
interface Reader {
  cursor: BodyCursor;
  at: number;
  line: string;
  pos: number;
  trivia: Trivia;
  opts: LiteralOpts;
}

function lineNo(r: Reader): number {
  return r.cursor.lineNo(r.at);
}

function col(r: Reader): number {
  return r.pos + 1;
}

/** Skip spaces/tabs on the current line. */
function skipInlineWs(r: Reader): void {
  while (r.pos < r.line.length && (r.line[r.pos] === " " || r.line[r.pos] === "\t")) r.pos += 1;
}

/** Skip separators: spaces/tabs, newlines (advance a line), and `,`. Stops on the first meaningful char. */
function skipSeparators(r: Reader): void {
  for (;;) {
    skipInlineWs(r);
    if (r.pos >= r.line.length) {
      r.at = r.cursor.next(r.at);
      if (r.cursor.atEnd(r.at)) fail(r.cursor.filePath, "unterminated literal — missing closing '}' or ']'", lineNo(r));
      r.line = r.cursor.text(r.at);
      r.pos = 0;
      continue;
    }
    if (r.line[r.pos] === ",") {
      r.pos += 1;
      continue;
    }
    return;
  }
}

/** Reposition the reader onto the last line of a sub-parse, `rest` chars from its end. */
function repositionAfter(r: Reader, next: number, rest: string): void {
  const lastLine = r.cursor.lineStartAt(next - 1);
  r.at = lastLine;
  r.line = r.cursor.text(lastLine);
  r.pos = r.line.length - rest.length;
}

function rejectProducing(r: Reader): never {
  fail(r.cursor.filePath, r.opts.dataOnlyMessage ?? PRODUCING_IN_DATA_MSG, lineNo(r), col(r));
}

/**
 * Index of the closing `"` of a leading `"…"` string in `s`, honoring `\"` and
 * skipping any `${…}` interpolation (a coalesce / join / comprehension) whose
 * nested `"` must not close the string, or -1.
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

/** Parse one value starting at the reader's position. Advances the reader past it. */
function parseValue(r: Reader): Expr {
  const head = r.line.slice(r.pos);
  const valueLoc: SourceLoc = { line: lineNo(r), col: col(r) };

  // Nested literals.
  if (head.startsWith("{")) {
    const sub = parseRecordLit(r.cursor, r.at, r.pos, valueLoc, r.trivia, r.opts);
    repositionAfter(r, sub.next, sub.rest);
    return sub.value;
  }
  if (head.startsWith("[")) {
    const sub = parseArrayLit(r.cursor, r.at, r.pos, valueLoc, r.trivia, r.opts);
    repositionAfter(r, sub.next, sub.rest);
    return sub.value;
  }

  // Triple-quoted string literal (multi-line data value).
  if (head.startsWith('"""')) {
    const { body, next, afterClose, rawBody, bodyLine } = readTripleQuoteBlock(r.cursor, r.at, head);
    validateInterpolation(rawBody, r.cursor.filePath, bodyLine, 1, "record field");
    const value: Expr = { kind: "literal", raw: tripleQuoteBodyToRaw(dedentTripleQuotedBody(body)) };
    r.trivia.setNode(value, { tripleQuoted: true, rawBody: body });
    repositionAfter(r, next, afterClose);
    return value;
  }

  // Single-line string literal (interpolation allowed inside).
  if (head.startsWith('"')) {
    const end = closingQuoteIndex(head);
    if (end === -1) fail(r.cursor.filePath, "unterminated string literal in record literal", lineNo(r), col(r));
    validateInterpolation(head.slice(1, end), r.cursor.filePath, lineNo(r), col(r) + 1, "record field");
    r.pos += end + 1;
    return { kind: "literal", raw: head.slice(0, end + 1) };
  }

  // `async <call>` fans out a producing field so the literal joins it concurrently
  // with the others (typed-records follow-up). Only in a producing position, and
  // only on a call — `async` on anything else keeps a diagnostic.
  if (/^async(?:\s|$)/.test(head)) {
    if (!r.opts.allowProducing) rejectProducing(r);
    const afterAsync = head.slice("async".length).replace(/^[ \t]+/, "");
    // `async prompt …` fans out a prompt field / comprehension element: advance past
    // `async `, parse the prompt in place, then mark it async so the builder joins it
    // concurrently.
    if (afterAsync === "prompt" || afterAsync.startsWith("prompt ")) {
      r.pos += head.length - afterAsync.length;
      const prompt = parseValue(r);
      if (prompt.kind !== "prompt") {
        fail(r.cursor.filePath, "async must be followed by a call or prompt, e.g. { a: async f() }", valueLoc.line, valueLoc.col);
      }
      return { ...prompt, async: true as const };
    }
    const call = CALL_HEAD_RE.test(afterAsync) ? parseCallRefMultiline(r.cursor, r.at, afterAsync) : null;
    if (!call) {
      fail(
        r.cursor.filePath,
        "async must be followed by a call in a record literal field, e.g. { a: async f() }",
        valueLoc.line,
        valueLoc.col,
      );
    }
    repositionAfter(r, call.next, call.rest);
    return {
      kind: "call",
      callee: { value: call.ref, loc: valueLoc },
      async: true as const,
      ...(call.args ? { args: call.args } : {}),
    };
  }

  // Producing forms — only in a const / return literal.
  if (head === "prompt" || head.startsWith("prompt ")) {
    if (!r.opts.allowProducing) rejectProducing(r);
    const promptArg = head === "prompt" ? "" : head.slice("prompt ".length);
    // A single-line named-prompt invocation `prompt foo(args)`: parse the call
    // directly so a trailing field separator after `)` is left for the loop
    // (parsePromptStep would reject it as trailing content).
    const named = parseCallRef(promptArg);
    if (named) {
      const value: Expr = {
        kind: "prompt",
        raw: "",
        loc: valueLoc,
        name: named.ref,
        ...(named.args ? { args: named.args } : {}),
      };
      r.pos = r.line.length - named.rest.length;
      return value;
    }
    const { step, next, rest } = parsePromptStep(r.cursor, r.at, promptArg, col(r), undefined, r.trivia, true);
    if (step.type !== "exec" || step.body.kind !== "prompt") {
      fail(r.cursor.filePath, "invalid prompt field in record literal", valueLoc.line, valueLoc.col);
    }
    const body = step.body;
    const stepTrivia = r.trivia.getNode(step);
    if (stepTrivia) {
      r.trivia.setNode(body, {
        ...(stepTrivia.bodyKind ? { bodyKind: stepTrivia.bodyKind } : {}),
        ...(stepTrivia.bodyIdentifier ? { bodyIdentifier: stepTrivia.bodyIdentifier } : {}),
        ...(stepTrivia.rawBody !== undefined ? { rawBody: stepTrivia.rawBody } : {}),
      });
    }
    repositionAfter(r, next, rest ?? "");
    return body;
  }
  if (head === "match" || head.startsWith("match ")) {
    if (!r.opts.allowProducing) rejectProducing(r);
    const after = head === "match" ? "" : head.slice("match ".length);
    const { expr, next } = parseMatchAfterKeyword(r.cursor, r.at, after, valueLoc);
    repositionAfter(r, next, "");
    return { kind: "match", match: expr };
  }
  if (startsScript(r.cursor.filePath, head)) {
    if (!r.opts.allowProducing) rejectProducing(r);
    const result = parseAnonymousInlineScript(r.cursor, r.at, head, lineNo(r), col(r), true);
    const value: Expr = {
      kind: "inline_script",
      body: result.body,
      ...(result.lang ? { lang: result.lang } : {}),
      args: result.args,
    };
    r.trivia.setNode(value, { scriptBodyKind: result.fenced ? "fenced" : "oneline" });
    repositionAfter(r, result.next, result.trailing ?? "");
    return value;
  }
  // A field-path value ending in `.join(sep)` is a scalar reference (array join),
  // not a managed call; store it unquoted like any dotted reference below.
  const joinPath = matchLeadingJoinPath(head);
  if (joinPath !== null) {
    r.pos += joinPath.length;
    return { kind: "literal", raw: joinPath };
  }
  // Managed call `ref(args)` / `alias.ref(args)`.
  if (CALL_HEAD_RE.test(head)) {
    if (!r.opts.allowProducing) rejectProducing(r);
    const call = parseCallRefMultiline(r.cursor, r.at, head);
    if (call) {
      repositionAfter(r, call.next, call.rest);
      return { kind: "call", callee: { value: call.ref, loc: valueLoc }, ...(call.args ? { args: call.args } : {}) };
    }
  }

  // Data scalars: number, boolean, then a bare / dotted reference.
  const numberMatch = NUMBER_RE.exec(head);
  if (numberMatch && !IDENT_RE.test(head)) {
    r.pos += numberMatch[0].length;
    return { kind: "literal", raw: numberMatch[0] };
  }
  const boolMatch = /^(true|false)\b/.exec(head);
  if (boolMatch) {
    r.pos += boolMatch[0].length;
    return { kind: "literal", raw: boolMatch[0] };
  }
  const refMatch = DOTTED_REF_RE.exec(head);
  if (refMatch) {
    r.pos += refMatch[0].length;
    // A bare / dotted reference is stored unquoted; the validator types it and the
    // runtime resolves it (a record binding yields a record, otherwise a string).
    return { kind: "literal", raw: refMatch[0] };
  }

  fail(
    r.cursor.filePath,
    "invalid record literal value; expected a string, number, true/false, reference, nested literal, call, prompt, or match",
    valueLoc.line,
    valueLoc.col,
  );
}

/**
 * Parse one field value / array element, allowing a trailing `<path> ?? <default>`
 * coalesce (optional values) in every literal position. Delegates to `parseValue`,
 * then — when a top-level `??` follows — wraps it in a `coalesce` Expr using the
 * shared default grammar (so a call default is `E_PARSE` like anywhere else).
 */
function parseValueCoalesce(r: Reader): Expr {
  const loc: SourceLoc = { line: lineNo(r), col: col(r) };
  const value = parseValue(r);
  skipInlineWs(r);
  if (r.line.slice(r.pos, r.pos + 2) !== "??") return value;
  if (value.kind !== "literal") {
    fail(r.cursor.filePath, "?? needs an optional value on the left (a name or a field path)", loc.line, loc.col);
  }
  const { coalesce, afterPos } = literalCoalesceAt(r.cursor, r.at, r.pos, value.raw, loc);
  r.pos = afterPos;
  return { kind: "coalesce", coalesce };
}

/** 0-based index of the `{` / `[` at or after `openPos` on `line`; fails if none. */
function openerAt(cursor: BodyCursor, lineText: string, openPos: number, at: number, bracket: string): number {
  let i = openPos;
  while (i < lineText.length && (lineText[i] === " " || lineText[i] === "\t")) i += 1;
  if (lineText[i] !== bracket) {
    fail(cursor.filePath, `expected '${bracket}' to open a literal`, cursor.lineNo(at), i + 1);
  }
  return i;
}

/** Parse a record literal whose `{` is at `openPos` on the line at `at`. */
export function parseRecordLit(
  cursor: BodyCursor,
  at: number,
  openPos: number,
  loc: SourceLoc,
  trivia: Trivia = createTrivia(),
  opts: LiteralOpts = { allowProducing: true },
): LiteralResult {
  const r: Reader = { cursor, at, line: cursor.text(at), pos: 0, trivia, opts };
  r.pos = openerAt(cursor, r.line, openPos, at, "{") + 1;
  const fields: RecordLitField[] = [];
  const seen = new Set<string>();
  for (;;) {
    skipSeparators(r);
    if (r.line[r.pos] === "}") {
      r.pos += 1;
      return { value: { kind: "record_lit", fields, loc }, next: cursor.next(r.at), rest: r.line.slice(r.pos) };
    }
    const fieldLoc: SourceLoc = { line: lineNo(r), col: col(r) };
    const nameMatch = IDENT_RE.exec(r.line.slice(r.pos));
    if (!nameMatch) {
      fail(cursor.filePath, "expected a field name in record literal (e.g. { name: value })", fieldLoc.line, fieldLoc.col);
    }
    const name = nameMatch[0];
    checkReservedFieldName(cursor.filePath, name, fieldLoc.line, fieldLoc.col);
    r.pos += name.length;
    skipInlineWs(r);
    if (r.line[r.pos] !== ":") {
      fail(cursor.filePath, `expected ':' after field "${name}" in record literal`, lineNo(r), col(r));
    }
    r.pos += 1;
    skipInlineWs(r);
    if (seen.has(name)) {
      fail(cursor.filePath, `duplicate field "${name}" in record literal`, fieldLoc.line, fieldLoc.col);
    }
    seen.add(name);
    const value = parseValueCoalesce(r);
    fields.push({ name, value, loc: fieldLoc });
  }
}

/** Parse an array literal whose `[` is at `openPos` on the line at `at`. */
export function parseArrayLit(
  cursor: BodyCursor,
  at: number,
  openPos: number,
  loc: SourceLoc,
  trivia: Trivia = createTrivia(),
  opts: LiteralOpts = { allowProducing: true },
): LiteralResult {
  const r: Reader = { cursor, at, line: cursor.text(at), pos: 0, trivia, opts };
  r.pos = openerAt(cursor, r.line, openPos, at, "[") + 1;
  const elements: Expr[] = [];
  skipSeparators(r);
  if (r.line[r.pos] === "]") {
    r.pos += 1;
    return { value: { kind: "array_lit", elements, loc }, next: cursor.next(r.at), rest: r.line.slice(r.pos) };
  }
  // Parse the first element, which may be a `<path> ?? <default>` coalesce (optional
  // values). When a `for` keyword follows it on the same line, this is a list
  // comprehension `[ <element> for x in xs [ if … ] ]`, not an array literal; the
  // comprehension tail parser reads the rest through the closing `]`.
  const first = parseValueCoalesce(r);
  skipInlineWs(r);
  if (/^for(?![A-Za-z0-9_])/.test(r.line.slice(r.pos))) {
    const { value, afterPos } = parseComprehensionTail(cursor, r.at, r.pos, first, loc, parseCallRef);
    r.pos = afterPos;
    return { value, next: cursor.next(r.at), rest: r.line.slice(r.pos) };
  }
  elements.push(first);
  for (;;) {
    skipSeparators(r);
    if (r.line[r.pos] === "]") {
      r.pos += 1;
      return { value: { kind: "array_lit", elements, loc }, next: cursor.next(r.at), rest: r.line.slice(r.pos) };
    }
    elements.push(parseValueCoalesce(r));
  }
}

/** Parse a `{`- or `[`-led literal value whose opener is at `openPos` on the line at `at`. */
export function parseLiteralValue(
  cursor: BodyCursor,
  at: number,
  openPos: number,
  loc: SourceLoc,
  trivia: Trivia,
  opts: LiteralOpts,
): LiteralResult {
  let i = openPos;
  const line = cursor.text(at);
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i += 1;
  return line[i] === "["
    ? parseArrayLit(cursor, at, i, loc, trivia, opts)
    : parseRecordLit(cursor, at, i, loc, trivia, opts);
}
