// List comprehension tail parsing: `for <iterVar> in <source> [ if <filter> ]`
// after an already-parsed element expression, up to the closing `]`. The element
// is parsed by the record/array literal parser (which owns producing forms and
// multi-line values); this module reads the `for … in … [if …]` tail from the
// single line the element ended on. The `if` filter reuses the shared `if`
// condition grammar (`if-condition.ts`), so a comprehension filter accepts
// exactly what a block `if` does.

import type { ComprehensionFilter, Coalesce, CoalesceDefault, Expr, SourceLoc } from "../types";
import { BodyCursor, adjacent, isPunct } from "./body-cursor";
import { fail } from "./core";
import { parseCoalesceDefault, parseDataLiteralTokens, readCoalesceDefault, singleTokenDefault } from "./data-literal";
export { parseDataLiteralTokens } from "./data-literal";
import { SliceLexer, type SliceMode } from "./slice-lexer";
import { COND_OPERATORS, checkOperandCompat, operandFromRaw, readPathHops } from "./if-condition";
import type { Token } from "./lexer";

const PAIR: SliceMode = { triple: "pair" };
const REGEX: SliceMode = { regex: true, triple: "pair" };

const COMP_SYNTAX =
  "invalid comprehension; expected: [ <expr> for <name> in <source> [ if <subject> <op> <operand> ] ]";

/**
 * Parse the comprehension tail on the line at `at`, starting at 0-based column
 * `startPos` (just past the element). Returns the finished `comprehension` Expr
 * and the 0-based column just after the closing `]`.
 */
export function parseComprehensionTail(
  cursor: BodyCursor,
  at: number,
  startPos: number,
  element: Expr,
  loc: SourceLoc,
): { value: Expr; afterPos: number } {
  const line = cursor.text(at);
  const lineNo = cursor.lineNo(at);
  const L = new SliceLexer(cursor.filePath, line, lineNo, 1, 0);
  const col = (pos: number): number => pos + 1;
  const bad = (pos: number): never => fail(cursor.filePath, COMP_SYNTAX, lineNo, col(pos));

  const forTok = L.at(startPos, PAIR);
  if (forTok?.kind !== "ident" || forTok.text !== "for") bad(startPos);
  const iterTok = L.at(L.end(forTok!), PAIR);
  if (iterTok?.kind !== "ident") bad(L.end(forTok!));
  const inTok = L.at(L.end(iterTok!), PAIR);
  if (inTok?.kind !== "ident" || inTok.text !== "in") bad(L.end(iterTok!));

  const srcBase = L.at(L.end(inTok!), PAIR);
  if (srcBase?.kind !== "ident") bad(L.end(inTok!));
  const srcPath = readPathHops(L, srcBase!, PAIR);
  if (!srcPath) bad(srcBase!.offset);
  const sourceVar = srcPath!.text;
  const sourceLoc: SourceLoc = { line: lineNo, col: srcBase!.col };

  // `for x in <source> ?? <default>` (optional values): an optional array source
  // iterated with a default, same shape as a block `for`.
  let coalesce: Coalesce | undefined;
  let after: Token = srcPath!.last;
  const maybeOp = L.at(L.end(after), PAIR);
  if (isPunct(maybeOp, "??")) {
    const def = readDefault(L, L.end(maybeOp!), cursor.filePath, maybeOp!);
    coalesce = {
      source: sourceVar,
      sourceLoc,
      opLoc: { line: lineNo, col: maybeOp!.col },
      default: def.value,
    };
    after = def.last;
  }

  // Optional `if <subject> <op> <operand>` filter (reuses the `if` grammar).
  let filter: ComprehensionFilter | undefined;
  let next = L.at(L.end(after), PAIR);
  if (next?.kind === "ident" && next.text === "if") {
    const f = readFilter(L, L.end(next), cursor.filePath, lineNo);
    filter = f.filter;
    next = L.at(f.afterPos, PAIR);
  }

  if (!isPunct(next, "]")) bad(next ? next.offset : line.length);
  const value: Expr = {
    kind: "comprehension",
    element,
    iterVar: iterTok!.text,
    sourceVar,
    sourceLoc,
    ...(coalesce ? { coalesce } : {}),
    ...(filter ? { filter } : {}),
    loc,
  };
  return { value, afterPos: L.end(next!) };
}

/**
 * True when a `[`-led token slice (a call argument or `send` payload) is a list
 * comprehension: a `for` keyword appears at the top bracket level inside the `[`.
 */
export function tokensAreComprehension(toks: Token[]): boolean {
  if (!(toks[0]?.kind === "punct" && toks[0].text === "[")) return false;
  let depth = 0;
  for (const t of toks) {
    if (t.kind === "punct" && (t.text === "[" || t.text === "{" || t.text === "(")) depth += 1;
    else if (t.kind === "punct" && (t.text === "]" || t.text === "}" || t.text === ")")) depth -= 1;
    else if (depth === 1 && t.kind === "ident" && t.text === "for") return true;
  }
  return false;
}

/**
 * Parse a comprehension from a `[`-led token slice in a data position (a call
 * argument or `send` payload). The element is parsed **data-only** from the
 * tokens before `for` (producing calls / prompts are rejected there, like any
 * literal in an argument); the `for … in … [if …]` tail is read from the source
 * line, so it supports the full source / coalesce / filter grammar. `source` is
 * the string the tokens index into.
 */
export function parseComprehensionFromTokens(toks: Token[], source: string, filePath: string): Expr {
  const open = toks[0]!;
  let depth = 0;
  let forIdx = -1;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (t.kind === "punct" && (t.text === "[" || t.text === "{" || t.text === "(")) depth += 1;
    else if (t.kind === "punct" && (t.text === "]" || t.text === "}" || t.text === ")")) depth -= 1;
    else if (depth === 1 && t.kind === "ident" && t.text === "for") { forIdx = i; break; }
  }
  if (forIdx === -1) fail(filePath, COMP_SYNTAX, open.line, open.col);
  const elementToks = toks.slice(1, forIdx);
  if (elementToks.length === 0) fail(filePath, COMP_SYNTAX, open.line, open.col);
  const element = parseDataLiteralTokens(elementToks, filePath);
  const cursor = BodyCursor.of(filePath, source);
  const forTok = toks[forIdx]!;
  const at = cursor.lineStartAt(forTok.offset);
  const loc: SourceLoc = { line: open.line, col: open.col };
  return parseComprehensionTail(cursor, at, forTok.offset - at, element, loc).value;
}

/**
 * Read a `<source> ?? <default>` coalesce whose `??` is at 0-based column `opPos`
 * on the line at `at`, for a record / array literal field value or element (optional
 * values). `source` is the already-parsed field path. The default runs to the first
 * field / element boundary via {@link readCoalesceDefault}. Returns the Coalesce and
 * the 0-based column just after the default.
 */
export function literalCoalesceAt(
  cursor: BodyCursor,
  at: number,
  opPos: number,
  source: string,
  sourceLoc: SourceLoc,
): { coalesce: Coalesce; afterPos: number } {
  const L = new SliceLexer(cursor.filePath, cursor.text(at), cursor.lineNo(at), 1, 0);
  const toks = L.all(opPos, PAIR);
  const opTok = toks[0]!;
  const { def, end } = readCoalesceDefault(toks, cursor.filePath);
  return {
    coalesce: { source, sourceLoc, opLoc: { line: opTok.line, col: opTok.col }, default: def },
    afterPos: L.end(toks[end - 1]!),
  };
}

/** Read a `??` default starting at `pos`: a balanced `[ … ]` / `{ … }` data literal or a single token. */
function readDefault(
  L: SliceLexer,
  pos: number,
  filePath: string,
  opTok: Token,
): { value: CoalesceDefault; last: Token } {
  const first = L.at(pos, PAIR);
  if (!first) fail(filePath, COMP_SYNTAX, opTok.line, opTok.col);
  const toks: Token[] = [first!];
  let last = first!;
  if (first!.kind === "punct" && (first!.text === "[" || first!.text === "{")) {
    let depth = 0;
    for (let t: Token | undefined = first; t; t = L.at(L.end(t), PAIR)) {
      last = t;
      if (t !== first) toks.push(t);
      if (t.kind === "punct" && (t.text === "[" || t.text === "{" || t.text === "(")) depth += 1;
      else if (t.kind === "punct" && (t.text === "]" || t.text === "}" || t.text === ")")) {
        depth -= 1;
        if (depth === 0) return { value: parseCoalesceDefault(toks, filePath, opTok), last };
      }
    }
    fail(filePath, COMP_SYNTAX, opTok.line, opTok.col);
  }
  // A single-token default (string / number / bare name) — parsed by the shared helper.
  return { value: parseCoalesceDefault(toks, filePath, opTok), last };
}

/** Read the `<subject> [?? <default>] <op> <operand>` of an `if` filter, from `pos`. */
function readFilter(
  L: SliceLexer,
  pos: number,
  filePath: string,
  lineNo: number,
): { filter: ComprehensionFilter; afterPos: number } {
  const bad = (p: number): never => fail(filePath, COMP_SYNTAX, lineNo, p + 1);
  const subjBase = L.at(pos, PAIR);
  if (subjBase?.kind !== "ident") bad(pos);
  const subjPath = readPathHops(L, subjBase!, PAIR);
  if (!subjPath) bad(subjBase!.offset);
  const subject = subjPath!.text;
  let last = subjPath!.last;

  // `if <subject> ?? <default> <op> …`: `??` binds tighter than the comparison.
  let coalesce: Coalesce | undefined;
  const maybeOp = L.at(L.end(last), PAIR);
  if (isPunct(maybeOp, "??")) {
    const defTok = L.at(L.end(maybeOp!), PAIR);
    const def = defTok ? singleTokenDefault(defTok) : null;
    if (!defTok || !def) bad(maybeOp!.offset);
    coalesce = {
      source: subject,
      sourceLoc: { line: lineNo, col: subjBase!.col },
      opLoc: { line: lineNo, col: maybeOp!.col },
      default: def!,
    };
    last = defTok!;
  }

  const op = L.at(L.end(last), PAIR);
  if (op?.kind !== "punct" || !COND_OPERATORS.includes(op.text) || adjacent(last, op)) bad(op ? op.offset : last.offset);
  const operandTok = L.at(L.end(op!), REGEX);
  if (!operandTok || (operandTok.kind !== "string" && operandTok.kind !== "regex")) bad(op!.offset);
  const operator = op!.text as ComprehensionFilter["operator"];
  const operand = operandFromRaw(operandTok!.text);
  checkOperandCompat(filePath, operator, operand, lineNo, subjBase!.col);
  return { filter: { subject, operator, operand, ...(coalesce ? { coalesce } : {}) }, afterPos: L.end(operandTok!) };
}
