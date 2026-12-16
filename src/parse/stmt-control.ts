// Control-flow statements in a def body: `if` / `else if` / `else`, `for … in`,
// and a standalone `match`. Bodies recurse through `c.parse.body`.

import type { Coalesce, Condition } from "../types";
import { fail } from "./core";
import { parseCoalesceDefault } from "./data-literal";
import { parseMatchAfterKeyword } from "./match";
import { adjacent, isPunct, keyOf } from "./body-cursor";
import { afterKeyword, execStep, isKeywordForm, type BlockCtx, type BlockResult } from "./block-ctx";
import { SliceLexer, type SliceMode } from "./slice-lexer";
import { parseCallRef } from "./call-args";
import { COND_OPERATORS, readCondition, readMethodHopTokens } from "./if-condition";

const OPERATORS = COND_OPERATORS;
const PAIR: SliceMode = { triple: "pair" };

/**
 * The condition of `if <condition> {` from its tokens: `text` is the line from
 * the `if` keyword on, at line `lineNo`, column `col`. The condition is the shared
 * grammar of `if-condition.ts` (comparisons, calls, `&&` / `||`, `!( … )`,
 * parentheses); `{` ends the line. Null when the line is not that shape.
 */
function readIfCondition(filePath: string, text: string, lineNo: number, col: number): Condition | null {
  const L = new SliceLexer(filePath, text, lineNo, col, 0);
  const kw = L.at(0, PAIR);
  if (kw?.kind !== "ident" || kw.text !== "if" || !/\s/.test(text.charAt(L.end(kw)))) return null;
  const read = readCondition(L, L.end(kw), { filePath, readCall: parseCallRef, anchorCol: col });
  if (!read) return null;
  const brace = L.at(read.afterPos, PAIR);
  if (!isPunct(brace, "{") || L.at(L.end(brace!), PAIR)) return null;
  return read.cond;
}

const INVALID_IF =
  'invalid if syntax; expected: if <subject> <op> <operand> { ... } where subject is a name, field path, or call, op is ==, !=, =~, !~, <, <=, >, or >=, and operand is "string", /regex/, or a number; join comparisons with && or ||, group them with ( ... ), negate a group with !( ... )';

/**
 * Parse one `if` / `else if` arm and its body, recursing into `else if` chains.
 * A chain desugars to nested `if`/`else`: each `else if` arm becomes the single
 * `if` step inside the parent arm's `elseBody`, matching a human-written tree.
 *
 * `headAt` is the position of the head line; for an `else if` arm the
 * condition is read from the `if` token after `} else`.
 */
function parseIfArm(c: BlockCtx, headAt: number, isElseIf: boolean): BlockResult {
  const toks = c.cursor.tokens(headAt);
  const ifTok = toks[isElseIf ? 2 : 0]!;
  const ifCol = ifTok.col;
  const headNo = c.cursor.lineNo(headAt);
  const ifLoc = { line: headNo, col: ifCol };
  // The head line without any trailing `# …` comment, so `if … {  # c` reads
  // the condition up to the `{` and no further.
  const head = c.cursor.splitComment(headAt).content.trim().slice(ifTok.offset - toks[0]!.offset);
  const cond = readIfCondition(c.filePath, head, headNo, ifCol);
  if (!cond) {
    fail(c.filePath, INVALID_IF, headNo, ifCol);
  }
  const thenResult = c.parse.body(c, c.cursor.next(headAt), headNo, {
    allowElseTerminator: true,
    inNestedDef: c.opts?.inNestedDef,
  });
  if (isElseIf && thenResult.steps.length === 0) {
    fail(c.filePath, '"else if" body cannot be empty', headNo, ifCol);
  }
  const base = {
    type: "if" as const,
    cond,
    body: thenResult.steps,
    loc: ifLoc,
  };
  if (thenResult.closedWithElseIf) {
    const nested = parseIfArm(c, thenResult.next, true);
    return { step: { ...base, elseBody: [nested.step] }, next: nested.next };
  }
  if (thenResult.closedWithElse) {
    // The `} else {` line opens the else body: its line number is the one before `next`.
    const elseResult = c.parse.body(c, thenResult.next, c.cursor.lineNo(thenResult.next) - 1, {
      inNestedDef: c.opts?.inNestedDef,
    });
    return { step: { ...base, elseBody: elseResult.steps }, next: elseResult.next };
  }
  return { step: base, next: thenResult.next };
}

export function tryParseIf(c: BlockCtx): BlockResult | null {
  const head = c.tokens[0]!;
  if (!readIfCondition(c.filePath, c.inner, c.innerNo, head.col)) {
    if (head.kind === "ident" && (isPunct(c.tokens[1], "(") || /^\s/.test(afterKeyword(c)))) {
      diagnoseIf(c);
    }
    return null;
  }
  return parseIfArm(c, c.at, false);
}

/**
 * A malformed `if` that `readIfCondition` rejected: say which part is wrong.
 * (`if <name> {` — no comparison — and `!` before a bare comparison are reported
 * by the condition reader itself.) `if <name> <op> <bareword> {` has a right
 * operand that is not a literal. Any other shape (bad subject, unterminated
 * operand, old command form) keeps the generic message.
 */
function diagnoseIf(c: BlockCtx): never {
  const toks = c.tokens;
  // Arithmetic in a condition (`if a + b > 3`) is `E_PARSE`: computation stays in
  // scripts. An arithmetic operator sits between two value tokens (so a negative
  // operand like `< -1` and a `/regex/` are not misread).
  const isValue = (t: typeof toks[number] | undefined): boolean =>
    !!t && (t.kind === "ident" || t.kind === "number" || (t.kind === "punct" && (t.text === ")" || t.text === "]")));
  const arith = toks.find(
    (t, k) => k > 0 && t.kind === "other" && t.text.length === 1 && "+-*/".includes(t.text) && isValue(toks[k - 1]) && isValue(toks[k + 1]),
  );
  if (arith) {
    fail(c.filePath, "arithmetic is not supported; compute it in a script", c.innerNo, arith.col);
  }
  // Index of the token after the subject (`name` or `name.field`).
  let i = 2;
  if (isPunct(toks[2], ".") && toks[3]?.kind === "ident") i = 4;
  const operand = toks[i + 1];
  if (
    toks[i]?.kind === "punct" &&
    OPERATORS.includes(toks[i]!.text) &&
    (operand?.kind === "ident" || operand?.kind === "number") &&
    isPunct(toks[i + 2], "{") &&
    i + 2 === toks.length - 1
  ) {
    fail(c.filePath, 'if right side must be a string, regex, number, true or false literal: if <name> == "value" { … }', c.innerNo, operand.col);
  }
  fail(c.filePath, INVALID_IF, c.innerNo, toks[0]!.col);
}

const FOR_SYNTAX = "invalid for syntax; expected: for <identifier> in <identifier> { ... }";

export function tryParseFor(c: BlockCtx): BlockResult | null {
  const toks = c.tokens;
  const forTok = toks[0]!;
  const iter = toks[1];
  const inTok = toks[2];
  const base = toks[3];
  const forLoc = { line: c.innerNo, col: forTok.col };
  const headOk =
    forTok.kind === "ident" &&
    iter?.kind === "ident" &&
    inTok?.kind === "ident" &&
    inTok.text === "in" &&
    base?.kind === "ident";
  if (!headOk) {
    if (forTok.kind === "ident" && /^\s/.test(afterKeyword(c))) {
      fail(c.filePath, FOR_SYNTAX, c.innerNo, forLoc.col);
    }
    return null;
  }
  // The source is a bare identifier or a dotted field reference (`r.a.b`, any
  // depth), optionally through method hops (`out.lines()`, `s.split(",")`).
  // Segments must be adjacent (no spaces), matching dotted access elsewhere.
  let source = base.text;
  let i = 4;
  while (isPunct(toks[i], ".") && adjacent(toks[i - 1]!, toks[i]!)) {
    const field = toks[i + 1];
    if (field?.kind !== "ident" || !adjacent(toks[i]!, field)) {
      fail(c.filePath, FOR_SYNTAX, c.innerNo, forLoc.col);
    }
    const method = readMethodHopTokens(toks, i + 1);
    if (method === "malformed") fail(c.filePath, FOR_SYNTAX, c.innerNo, forLoc.col);
    if (method !== null) {
      source += method.text;
      i = method.next;
      continue;
    }
    source += `.${field.text}`;
    i += 2;
  }
  // `for x in <source> ?? <default> { … }` (optional values): an optional array
  // field iterated with a default. The default (`[]` / `[ … ]`) runs up to the
  // body `{`.
  let coalesce: Coalesce | undefined;
  if (isPunct(toks[i], "??")) {
    const braceIdx = toks.findIndex((t, j) => j > i && isPunct(t, "{"));
    if (braceIdx === -1) {
      fail(c.filePath, FOR_SYNTAX, c.innerNo, forLoc.col);
    }
    const defToks = toks.slice(i + 1, braceIdx);
    const def = parseCoalesceDefault(defToks, c.filePath, toks[i]!);
    coalesce = {
      source,
      sourceLoc: { line: c.innerNo, col: base.col },
      opLoc: { line: c.innerNo, col: toks[i]!.col },
      default: def,
    };
    i = braceIdx;
  }
  // `for` iterates a bare array value (`for x in xs { … }`) or a dotted array
  // field. To iterate an indexed element, bind it to a `const` first.
  if (!isPunct(toks[i], "{") || toks[i + 1] !== undefined) {
    fail(c.filePath, FOR_SYNTAX, c.innerNo, forLoc.col);
  }
  const sourceLoc = { line: c.innerNo, col: base.col };
  const { steps: body, next } = c.parse.body(c, c.cursor.next(c.at), c.innerNo, c.opts);
  return {
    step: { type: "for_each", iterVar: iter.text, sourceVar: source, sourceLoc, ...(coalesce ? { coalesce } : {}), body, loc: forLoc },
    next,
  };
}

export function tryParseElseError(c: BlockCtx): BlockResult | null {
  const elseCol = c.tokens[0]!.col;
  if (c.tokens[0]!.kind === "ident" && keyOf(c.tokens[1]) === "if") {
    fail(
      c.filePath,
      '"else if" must appear on the same line as the closing "}" of the preceding "if" block (e.g., "} else if ...")',
      c.innerNo,
      elseCol,
    );
  }
  fail(
    c.filePath,
    '"else" must appear on the same line as the closing "}" of an "if" block (e.g., "} else {")',
    c.innerNo,
    elseCol,
  );
}

export function tryParseStandaloneMatch(c: BlockCtx): BlockResult | null {
  if (!isKeywordForm(c, "match")) return null;
  const matchLoc = { line: c.innerNo, col: c.tokens[0]!.col };
  const after = c.inner === "match" ? "" : c.inner.slice("match ".length);
  const { expr, next } = parseMatchAfterKeyword(c.cursor, c.at, after, matchLoc);
  return { step: execStep({ kind: "match", match: expr }, matchLoc), next };
}

/**
 * How a line starting with `}` ends an `if` body: `} else {`, `} else if …`,
 * or a misplaced `else` (an error).
 */
export function elseTerminator(c: BlockCtx): "else" | "else_if" | null {
  const [close, elseTok, next] = c.tokens;
  if (!isPunct(close, "}") || keyOf(elseTok) !== "else") return null;
  if (keyOf(next) === "if") return "else_if";
  if (elseTok!.kind === "ident" && isPunct(next, "{") && c.tokens.length === 3) return "else";
  fail(
    c.filePath,
    '"else" must appear on the same line as the closing "}" of the "if" block, followed by "{" (e.g., "} else {")',
    c.innerNo,
    elseTok!.col,
  );
}
