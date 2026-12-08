// Postfix `fold` over an array: `SOURCE fold (ACC: T = INIT, X) { body }`. Shaped
// like `recover` (a typed binding plus a def-like body), valid only as a `const`
// or `return` value. The accumulator comes first, its type annotation `: T` and
// starting value `= INIT` are both required, and the body is parsed by the same
// statement parser used everywhere else (through `c.parse.body`). Detection is
// positional — a `fold` identifier at bracket depth 0 that has a source before it
// and a `(` after it — so a def literally named `fold` called as `fold(x)` (no
// source) is still an ordinary call.

import type { Coalesce, CoalesceDefault, Expr, SourceLoc } from "../types";
import { parseDefReturnType } from "../prompt-schema";
import { fail, failTypeParse } from "./core";
import { isPunct } from "./body-cursor";
import { SliceLexer, splitStatements } from "./slice-lexer";
import type { Token } from "./lexer";
import { coalesceFromText } from "./call-args";
import { parseCoalesceDefault } from "./data-literal";
import { isBareDottedIdentifierReturn, isBareIdentifierReturn } from "./workflow-return-dotted";
import type { BlockCtx } from "./block-ctx";

/** The required-shape error for a fold accumulator. */
const FOLD_ACC_MSG = "fold needs a typed accumulator with a starting value: fold (acc: T = init, x)";
/** The general fold-shape error. */
const FOLD_SHAPE_MSG = "invalid fold; expected: SOURCE fold (acc: T = init, x) { ... }";
/** A fold is a value, not a step: `catch` / `recover` cannot attach to it. */
const FOLD_CATCH_MSG = "catch / recover cannot attach to a fold; bind its inputs first or catch inside the body";

/** Is `tok` an opening bracket that increases nesting depth? */
function opensDepth(tok: Token): boolean {
  return tok.kind === "punct" && (tok.text === "(" || tok.text === "[" || tok.text === "{");
}
/** Is `tok` a closing bracket that decreases nesting depth? */
function closesDepth(tok: Token): boolean {
  return tok.kind === "punct" && (tok.text === ")" || tok.text === "]" || tok.text === "}");
}

/**
 * Index in `tokens` (from `start`) of the postfix `fold` keyword — a `fold`
 * identifier at bracket depth 0 immediately followed by `(` — or -1 when the RHS
 * is not a fold.
 */
function findFoldKeyword(tokens: Token[], start: number): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (opensDepth(t)) depth += 1;
    else if (closesDepth(t)) depth -= 1;
    else if (depth === 0 && t.kind === "ident" && t.text === "fold" && isPunct(tokens[i + 1], "(")) {
      return i;
    }
  }
  return -1;
}

/** Index of the `)` matching the `(` at `openIdx`, or -1. */
function matchParen(tokens: Token[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (opensDepth(t)) depth += 1;
    else if (closesDepth(t)) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** First top-level `=` punct index in `tokens[from..to)`, or -1. */
function topLevelEq(tokens: Token[], from: number, to: number): number {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const t = tokens[i]!;
    if (opensDepth(t)) depth += 1;
    else if (closesDepth(t)) depth -= 1;
    else if (depth === 0 && isPunct(t, "=")) return i;
  }
  return -1;
}

/** First top-level `,` punct index in `tokens[from..to)`, or -1. */
function topLevelComma(tokens: Token[], from: number, to: number): number {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const t = tokens[i]!;
    if (opensDepth(t)) depth += 1;
    else if (closesDepth(t)) depth -= 1;
    else if (depth === 0 && isPunct(t, ",")) return i;
  }
  return -1;
}

/**
 * Parse the fold body opened by the `{` token at `braceIdx` (`braceTok`). A `{`
 * that ends the header line opens a multi-line body (parsed line by line through
 * `c.parse.body`); otherwise the body is inline `{ stmt[; stmt]* }` on this line.
 * A `catch` / `recover` after the inline body is `E_PARSE` (a fold is a value;
 * handle failure on the steps inside it), like a record literal.
 */
function parseFoldBody(
  c: BlockCtx,
  toks: Token[],
  braceIdx: number,
  braceTok: Token,
): { steps: import("../types").StepDef[]; next: number } {
  const { filePath, innerRaw, innerNo } = c;
  // Multi-line: `{` is the last token on the header line. A `catch` / `recover`
  // attaching to the fold — on the body's closing `} catch (e) { … }` line (the
  // hook) or on its own line right after `}` (the peek below) — is the fold's to
  // reject, not the block parser's generic "not a statement".
  if (braceIdx === toks.length - 1) {
    const rejectCatch = (kw: Token): never => fail(filePath, FOLD_CATCH_MSG, kw.line, kw.col);
    const { steps, next } = c.parse.body(c, c.cursor.next(c.at), innerNo, { ...c.opts, onTrailingCatchRecover: rejectCatch });
    const trailing = c.cursor.tokens(next)[0];
    if (trailing?.kind === "ident" && (trailing.text === "catch" || trailing.text === "recover")) rejectCatch(trailing);
    return { steps, next };
  }
  // Inline: find the `}` that matches this `{`.
  const closeIdx = matchParen(toks, braceIdx);
  if (closeIdx < 0) fail(filePath, "unterminated fold body, expected \"}\"", innerNo, braceTok.col);
  const after = toks[closeIdx + 1];
  if (after) {
    if (after.kind === "ident" && (after.text === "catch" || after.text === "recover")) {
      fail(filePath, FOLD_CATCH_MSG, innerNo, after.col);
    }
    fail(filePath, "unexpected content after fold body", innerNo, after.col);
  }
  const inner = innerRaw.slice(braceTok.col, toks[closeIdx]!.col - 1);
  const content = new SliceLexer(filePath, inner, innerNo, 1, 0);
  const stmts = splitStatements(content, false).map(([from, to]) => content.text.slice(from, to));
  if (stmts.length === 0) fail(filePath, "fold body must contain at least one statement", innerNo, braceTok.col);
  const steps = stmts.map((stmt) => c.parse.inline(c, c.at, stmt));
  return { steps, next: c.cursor.next(c.at) };
}

/**
 * Parse a fold whose RHS begins at `rhsStartIdx` in `c.tokens` (just past the
 * `const name =` / `return` lead). `loc` is the step's location. Returns the
 * `fold` {@link Expr} and the position after the body's closing `}`, or `null`
 * when the RHS is not a fold (so the caller falls through to the normal grammar).
 */
export function tryParseFold(
  c: BlockCtx,
  rhsStartIdx: number,
): { value: Expr; next: number } | null {
  const toks = c.tokens;
  const foldIdx = findFoldKeyword(toks, rhsStartIdx);
  if (foldIdx < 0 || foldIdx === rhsStartIdx) return null;
  const { filePath, innerRaw, innerNo } = c;
  const foldTok = toks[foldIdx]!;

  // Source text: everything between the RHS start and the `fold` keyword.
  const firstSrc = toks[rhsStartIdx]!;
  const sourceText = innerRaw.slice(firstSrc.col - 1, foldTok.col - 1).trim();
  const sourceLoc: SourceLoc = { line: firstSrc.line, col: firstSrc.col };
  let sourceVar: string;
  let coalesce: Coalesce | undefined;
  if (sourceText.includes("??")) {
    const co = coalesceFromText(sourceText, filePath, firstSrc.line, firstSrc.col);
    if (!co) fail(filePath, FOLD_SHAPE_MSG, innerNo, firstSrc.col);
    coalesce = co!;
    sourceVar = co!.source;
  } else if (isBareDottedIdentifierReturn(sourceText) || isBareIdentifierReturn(sourceText)) {
    sourceVar = sourceText;
  } else {
    return fail(filePath, FOLD_SHAPE_MSG, innerNo, firstSrc.col);
  }

  // Params: `( acc : T = init , x )`.
  const openIdx = foldIdx + 1;
  const closeIdx = matchParen(toks, openIdx);
  if (closeIdx < 0) fail(filePath, FOLD_SHAPE_MSG, innerNo, foldTok.col);
  const accTok = toks[openIdx + 1];
  if (accTok?.kind !== "ident") fail(filePath, FOLD_ACC_MSG, innerNo, foldTok.col);
  const colonTok = toks[openIdx + 2];
  if (!isPunct(colonTok, ":")) fail(filePath, FOLD_ACC_MSG, innerNo, foldTok.col);
  const eqIdx = topLevelEq(toks, openIdx + 3, closeIdx);
  if (eqIdx < 0) fail(filePath, FOLD_ACC_MSG, innerNo, foldTok.col);
  const eqTok = toks[eqIdx]!;
  const commaIdx = topLevelComma(toks, eqIdx + 1, closeIdx);
  if (commaIdx < 0) fail(filePath, FOLD_SHAPE_MSG, innerNo, foldTok.col);
  const elemTok = toks[commaIdx + 1];
  if (elemTok?.kind !== "ident" || commaIdx + 2 !== closeIdx) {
    fail(filePath, FOLD_SHAPE_MSG, innerNo, foldTok.col);
  }

  // Accumulator type `T` (optionality kept as a flag; `T?` is E_VALIDATE).
  const typeText = innerRaw.slice(colonTok!.col, eqTok.col - 1).trim();
  const parsedType = parseDefReturnType(typeText);
  if (!parsedType.ok) failTypeParse(filePath, parsedType.code, parsedType.message, innerNo, colonTok!.col + 1);

  // Starting value `INIT` (same grammar as a `??` default).
  const initToks = toks.slice(eqIdx + 1, commaIdx);
  if (initToks.length === 0) fail(filePath, FOLD_ACC_MSG, innerNo, foldTok.col);
  const init: CoalesceDefault = parseCoalesceDefault(initToks, filePath, eqTok);

  // The body opens with `{` right after the params. A `{` that ends the header
  // line is a multi-line body (lives on the following lines); otherwise the body
  // is inline `{ stmt[; stmt]* }` on this line.
  const braceTok = toks[closeIdx + 1];
  if (!isPunct(braceTok, "{")) {
    fail(filePath, `${FOLD_SHAPE_MSG} (the body opens with "{")`, innerNo, foldTok.col);
  }
  const { steps, next } = parseFoldBody(c, toks, closeIdx + 1, braceTok!);

  const value: Expr = {
    kind: "fold",
    sourceVar,
    sourceLoc,
    ...(coalesce ? { coalesce } : {}),
    accName: accTok.text,
    accType: parsedType.type,
    ...(parsedType.optional ? { accTypeOptional: true } : {}),
    init,
    elemName: elemTok.text,
    body: steps,
    loc: { line: foldTok.line, col: foldTok.col },
  };
  return { value, next };
}
