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
import { comprehensionInterpLength, decodeJoinSep } from "../field-path";
import { parseCoalesceDefault, parseDataLiteralTokens, readCoalesceDefault, singleTokenDefault } from "./data-literal";
export { parseDataLiteralTokens } from "./data-literal";
import { SliceLexer, type SliceMode } from "./slice-lexer";
import { COND_OPERATORS, ORDERING_OPERATORS, checkOperandCompat, readCondOperand, readPathHops } from "./if-condition";
import { tokenize, type Token } from "./lexer";

const PAIR: SliceMode = { triple: "pair" };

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
  const operator = op!.text as ComprehensionFilter["operator"];
  const read = readCondOperand(L, op!, ORDERING_OPERATORS.includes(operator));
  if (!read) bad(op!.offset);
  checkOperandCompat(filePath, operator, read!.operand, lineNo, subjBase!.col);
  return { filter: { subject, operator, operand: read!.operand, ...(coalesce ? { coalesce } : {}) }, afterPos: read!.afterPos };
}

/** The `E_PARSE` message for an illegal suffix after a `${[ … ]}` comprehension. */
const STRING_COMP_SUFFIX_MSG =
  "a comprehension in ${…} may be followed only by .join(sep) or .length";

/** One `${[ … ].join(";")}` comprehension interpolation located in string content. */
export interface StringComprehensionMatch {
  /** Offset of the `$` of `${` in the scanned content. */
  index: number;
  /** Length of the whole `${…}` match. */
  length: number;
  /** The text between `${` and `}` (the comprehension plus any `.join(sep)` / `.length`). */
  inner: string;
}

/**
 * Locate every `${[ … ].join(";")}` / `${[ … ].length}` / `${[ … ]}` comprehension
 * interpolation in `content` (an escaped `\${…}` is literal text, so it is skipped).
 * Shares the balanced-region scan with the lexer / interpolation checker so all
 * three agree on where a comprehension interpolation starts and ends.
 */
export function scanStringComprehensions(content: string): StringComprehensionMatch[] {
  const out: StringComprehensionMatch[] = [];
  for (let i = 0; i + 1 < content.length; i += 1) {
    if (content[i] === "\\" && content[i + 1] === "$") {
      i += 1;
      continue;
    }
    if (content[i] !== "$" || content[i + 1] !== "{") continue;
    const len = comprehensionInterpLength(content, i, content.length);
    if (len > 0) {
      out.push({ index: i, length: len, inner: content.slice(i + 2, i + len - 1) });
      i += len - 1;
    }
  }
  return out;
}

/** What may follow the `]` of a `${[ … ]}` comprehension interpolation. */
export type StringComprehensionSuffix =
  | { kind: "none" }
  | { kind: "length" }
  | { kind: "join"; sep: string; sepIsName: boolean };

/** A parsed `${[ … ].join(sep)}` comprehension interpolation: the element expr plus its suffix. */
export interface ParsedStringComprehension {
  expr: Expr;
  suffix: StringComprehensionSuffix;
}

/**
 * Parse the inside of a `${ … }` comprehension interpolation (`inner`, the text
 * between the braces): a `[ … ]` comprehension optionally followed by `.join(sep)`
 * or `.length`. A bad shape is `E_PARSE`. The comprehension itself is parsed by the
 * shared token parser, so a `${…}` comprehension accepts exactly what a bracket
 * comprehension does, with the same field / source rules applied by the validator.
 */
export function parseStringComprehension(inner: string, filePath: string): ParsedStringComprehension {
  const toks = tokenize(inner, filePath);
  const first = toks[0];
  if (!first || !(first.kind === "punct" && first.text === "[")) {
    fail(filePath, STRING_COMP_SUFFIX_MSG, first?.line ?? 1, first?.col ?? 1);
  }
  let depth = 0;
  let closeIdx = -1;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (t.kind === "punct" && (t.text === "[" || t.text === "{" || t.text === "(")) depth += 1;
    else if (t.kind === "punct" && (t.text === "]" || t.text === "}" || t.text === ")")) {
      depth -= 1;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx === -1) fail(filePath, STRING_COMP_SUFFIX_MSG, first!.line, first!.col);
  const expr = parseComprehensionFromTokens(toks.slice(0, closeIdx + 1), inner, filePath);
  const suffix = parseJoinLengthSuffix(toks.slice(closeIdx + 1), filePath, first!);
  return { expr, suffix };
}

/** Parse the `.join(sep)` / `.length` suffix (or none) after a `${[ … ]}` comprehension. */
function parseJoinLengthSuffix(toks: Token[], filePath: string, anchor: Token): StringComprehensionSuffix {
  if (toks.length === 0) return { kind: "none" };
  const bad = (): never => fail(filePath, STRING_COMP_SUFFIX_MSG, toks[0]?.line ?? anchor.line, toks[0]?.col ?? anchor.col);
  if (!isPunct(toks[0], ".")) bad();
  const name = toks[1];
  if (name?.kind !== "ident") bad();
  if (name.text === "length" && toks.length === 2) return { kind: "length" };
  if (name.text === "join" && isPunct(toks[2], "(") && isPunct(toks[toks.length - 1], ")") && toks.length === 5) {
    const sep = toks[3]!;
    if (sep.kind === "string") return { kind: "join", sep: decodeJoinSep(sep.text.slice(1, -1)), sepIsName: false };
    if (sep.kind === "ident") return { kind: "join", sep: sep.text, sepIsName: true };
  }
  return bad();
}
