// Shared `if`-condition grammar: the field-path reader, the operator / operand
// grammar, and the whole-condition reader (`&&` / `||` / `!( … )` / `( … )` over
// comparisons whose subject is a name, field path, or call) used by both
// `if <condition> {` (stmt-control.ts) and a list comprehension's `if` filter
// (comprehension.ts). One definition so "what an `if` condition accepts" lives in
// a single place.

import { isIndexToken, type Token } from "./lexer";
import type { SliceLexer, SliceMode } from "./slice-lexer";
import { adjacent, isPunct } from "./body-cursor";
import { decodeQuotedInner, fail } from "./core";
import { COALESCE_DEFAULT_MSG, singleTokenDefault } from "./data-literal";
import type { Arg, Coalesce, CondCall, CondCompare, CondOperand, CondOperator, Condition } from "../types";

export type { CondOperand, CondOperator } from "../types";

/**
 * Parse `ref(args)` at the start of a string (the call-args parser, `parseCallRef`).
 * Passed in by the caller: the call-argument grammar itself contains comprehensions,
 * whose filters are conditions, so a static import here would be a cycle.
 */
export type ReadCall = (s: string) => { ref: string; args?: Arg[]; rest: string } | null;
export const COND_OPERATORS: readonly string[] = ["==", "!=", "=~", "!~", "<", "<=", ">", ">="];
/** The numeric ordering operators (both operands must be `number`). */
export const ORDERING_OPERATORS: readonly string[] = ["<", "<=", ">", ">="];

/** Operand position reads a regex (after `=~` / `!~`) or a `"string"`; a bare `/` opens a regex. */
const OPERAND_MODE: SliceMode = { regex: true, triple: "pair" };
/** A numeric literal operand: integer / decimal, optionally negative. */
const NUMBER_OPERAND_RE = /^(\s*)(-?[0-9]+(?:\.[0-9]+)?)/;

/** Method hops a field path may carry (`.join(sep)`, `.split(sep)`, `.lines()`). */
const METHOD_HOPS: ReadonlySet<string> = new Set(["join", "split", "lines"]);

/**
 * Read a field path from `base` through its adjacent `.field`, `[index]`, and
 * `.join(sep)` / `.split(sep)` / `.lines()` hops (array indexing / length / join /
 * split). Returns the
 * accumulated source text and the last token, or null when a hop is malformed.
 * Hop tokens must be adjacent, as the dot grammar elsewhere requires.
 */
export function readPathHops(L: SliceLexer, base: Token, mode: SliceMode): { text: string; last: Token } | null {
  let last = base;
  let text = base.text;
  for (;;) {
    const sep = L.at(L.end(last), mode);
    if (isPunct(sep, ".") && adjacent(last, sep!)) {
      const field = L.at(L.end(sep!), mode);
      if (field?.kind !== "ident" || !adjacent(sep!, field)) return null;
      // `.join(sep)` / `.split(sep)` carry a quoted-string or name separator,
      // `.lines()` none; with no `(` each stays an ordinary field hop (record field).
      const open = L.at(L.end(field), mode);
      if (METHOD_HOPS.has(field.text) && isPunct(open, "(") && adjacent(field, open!)) {
        let close = L.at(L.end(open!), mode);
        let arg = "";
        if (field.text !== "lines") {
          const septok = close;
          if (!septok || (septok.kind !== "string" && septok.kind !== "ident") || !adjacent(open!, septok)) return null;
          arg = septok.text;
          close = L.at(L.end(septok), mode);
          if (!isPunct(close, ")") || !adjacent(septok, close!)) return null;
        } else if (!isPunct(close, ")") || !adjacent(open!, close!)) return null;
        text += `.${field.text}(${arg})`;
        last = close!;
        continue;
      }
      text += `.${field.text}`;
      last = field;
      continue;
    }
    if (isPunct(sep, "[") && adjacent(last, sep!)) {
      const idx = L.at(L.end(sep!), mode);
      if (!isIndexToken(idx) || !adjacent(sep!, idx)) return null;
      const close = L.at(L.end(idx), mode);
      if (!isPunct(close, "]") || !adjacent(idx, close!)) return null;
      text += `[${idx.text}]`;
      last = close!;
      continue;
    }
    break;
  }
  return { text, last };
}

/**
 * Read a method hop — `.join(sep)` / `.split(sep)` (a quoted-string or name
 * separator) or `.lines()` — whose name token is `toks[i]` (just after the `.`).
 * Returns the hop's verbatim text and the index past its `)`; `null` when the name
 * is not a method followed by `(` (an ordinary field hop, so a record field named
 * `lines` stays field access); `"malformed"` for a bad argument list.
 */
export function readMethodHopTokens(toks: Token[], i: number): { text: string; next: number } | null | "malformed" {
  const name = toks[i];
  const open = toks[i + 1];
  if (name?.kind !== "ident" || open?.kind !== "punct" || open.text !== "(") return null;
  const isClose = (t: Token | undefined): boolean => t?.kind === "punct" && t.text === ")";
  if (name.text === "lines") return isClose(toks[i + 2]) ? { text: ".lines()", next: i + 3 } : "malformed";
  if (name.text !== "join" && name.text !== "split") return null;
  const sepTok = toks[i + 2];
  if (!sepTok || (sepTok.kind !== "string" && sepTok.kind !== "ident") || !isClose(toks[i + 3])) return "malformed";
  return { text: `.${name.text}(${sepTok.text})`, next: i + 4 };
}

/** Turn a raw operand token's text (`"…"` or `/…/`) into its typed operand; a string's `\\"` is decoded, as in a `match` pattern. */
export function operandFromRaw(rawOperand: string): CondOperand {
  return rawOperand.startsWith('"')
    ? { kind: "string_literal", value: decodeQuotedInner(rawOperand.slice(1, -1)) }
    : { kind: "regex", source: rawOperand.slice(1, -1) };
}

/**
 * Read the operand of an `if` / filter condition from the position just after the
 * operator token `op`: a `"string"`, a `/regex/`, `true` / `false`, or a numeric literal (`7`, `0.5`,
 * `-1` — read from the raw text since the tokenizer splits `-` and the decimal
 * point). When `allowRef` (the ordering operators `<` / `<=` / `>` / `>=`), a bare
 * `number`-typed name / field path is also accepted; for `==` / `!=` a bare name
 * stays unsupported, so the right side is a literal exactly as before. Returns the
 * typed operand and the 0-based index in `L.text` just past it, or null.
 */
export function readCondOperand(
  L: SliceLexer,
  op: Token,
  allowRef: boolean,
  readCall?: ReadCall,
): { operand: CondOperand; afterPos: number } | null {
  const opEnd = L.end(op);
  const tok = L.at(opEnd, OPERAND_MODE);
  if (!tok || adjacent(op, tok)) return null;
  if (tok.kind === "string" || tok.kind === "regex") {
    return { operand: operandFromRaw(tok.text), afterPos: L.end(tok) };
  }
  // A `true` / `false` literal (a `boolean` subject; validator-enforced). A path
  // starting with the word (`true.x`) is not a literal.
  if (tok.kind === "ident" && (tok.text === "true" || tok.text === "false")) {
    const path = readPathHops(L, tok, { triple: "pair" });
    if (path?.last === tok) return { operand: { kind: "boolean", value: tok.text === "true" }, afterPos: L.end(tok) };
  }
  // A numeric literal: match from the raw text (the lexer tokenizes `-1` and `0.5`
  // as several tokens), requiring the match not to run into an identifier.
  const rest = L.text.slice(opEnd);
  const m = NUMBER_OPERAND_RE.exec(rest);
  if (m && !/[A-Za-z0-9_.]/.test(rest.charAt(m[0].length))) {
    return { operand: { kind: "number", raw: m[2]! }, afterPos: opEnd + m[0].length };
  }
  // A `number`-typed name / field path, or a call returning `number` (typed by
  // the validator); ordering only.
  if (allowRef && tok.kind === "ident") {
    const path = readPathHops(L, tok, { triple: "pair" });
    if (!path) return null;
    const call = readCall ? readCondCall(L, tok, path, readCall) : null;
    if (call) return { operand: { kind: "number_call", call: call.call }, afterPos: call.afterPos };
    return { operand: { kind: "number_ref", path: path.text }, afterPos: L.end(path.last) };
  }
  return null;
}

/**
 * Enforce the operator / operand pairing: `==` / `!=` want a string, number, or
 * `true` / `false`, `=~` / `!~` a regex, and `<` / `<=` / `>` / `>=` a number.
 * A mismatch is `E_PARSE`.
 */
export function checkOperandCompat(
  filePath: string,
  operator: CondOperator,
  operand: CondOperand,
  line: number,
  col: number,
): void {
  const isNumber = operand.kind === "number" || operand.kind === "number_ref" || operand.kind === "number_call";
  const label = isNumber ? "number" : operand.kind === "boolean" ? "boolean" : operand.kind === "regex" ? "regex" : "string";
  if (operator === "==" || operator === "!=") {
    if (operand.kind === "regex") {
      fail(filePath, `operator "${operator}" requires a string operand ("..."), not a regex`, line, col);
    }
    return;
  }
  if (operator === "=~" || operator === "!~") {
    if (operand.kind !== "regex") {
      fail(filePath, `operator "${operator}" requires a regex operand (/pattern/), not a ${label}`, line, col);
    }
    return;
  }
  // `<` / `<=` / `>` / `>=`: numeric ordering.
  if (!isNumber) {
    fail(filePath, `operator "${operator}" requires a number operand (7, 0.5, or a number field), not a ${label}`, line, col);
  }
}

/** A call head: `name` or `alias.name` (no index / join hops). */
const CALL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/**
 * Read a call `ref(args)` whose name starts at `head` and spans `path` (already
 * read by `readPathHops`), when an adjacent `(` follows. A terminal `.join(sep)`
 * hop stays a path (it ends at its `)`). Null when this is not a call.
 */
function readCondCall(
  L: SliceLexer,
  head: Token,
  path: { text: string; last: Token },
  readCall: ReadCall,
): { call: CondCall; afterPos: number } | null {
  const open = L.at(L.end(path.last), PAIR_MODE);
  if (isPunct(path.last, ")") || !isPunct(open, "(") || !adjacent(path.last, open!) || !CALL_REF_RE.test(path.text)) return null;
  const from = L.rel(head);
  const parsed = readCall(L.text.slice(from));
  if (!parsed) fail(L.filePath, `unterminated call in condition: ${path.text}(…)`, head.line, head.col);
  const afterPos = L.text.length - parsed.rest.length;
  const call: CondCall = {
    callee: { value: parsed.ref, loc: { line: head.line, col: head.col } },
    ...(parsed.args ? { args: parsed.args } : {}),
    text: L.text.slice(from, afterPos),
  };
  return { call, afterPos };
}

const PAIR_MODE: SliceMode = { triple: "pair" };

/** How a condition reader reports: the file, and the column operand-pairing errors anchor at (or the subject's). */
export interface CondReadCtx {
  filePath: string;
  readCall: ReadCall;
  anchorCol?: number;
}

type CondRead = { cond: Condition; afterPos: number } | null;

/** Index of the first non-blank character at or after `pos`. */
function skipBlank(text: string, pos: number): number {
  let p = pos;
  while (p < text.length && (text[p] === " " || text[p] === "\t" || text[p] === "\r")) p += 1;
  return p;
}

/**
 * Read a whole condition from index `pos` of `L`: comparisons joined by `||`
 * (lowest precedence) and `&&`, each side a comparison, `( … )`, or `!( … )`.
 * Returns the condition and the index just past it, or null when the text is not
 * a condition (the caller reports its own shape error). A comparison without an
 * operator (`if r.ok {`) and `!` before a bare comparison are `E_PARSE` here, with
 * a hint.
 */
export function readCondition(L: SliceLexer, pos: number, ctx: CondReadCtx): CondRead {
  return readJoin(L, pos, ctx, "||");
}

function readJoin(L: SliceLexer, pos: number, ctx: CondReadCtx, op: "||" | "&&"): CondRead {
  const side = (p: number): CondRead => (op === "||" ? readJoin(L, p, ctx, "&&") : readUnary(L, p, ctx));
  let left = side(pos);
  for (;;) {
    if (!left) return null;
    const p = skipBlank(L.text, left.afterPos);
    if (!L.text.startsWith(op, p)) return left;
    const right = side(p + 2);
    if (!right) return null;
    const pair = { left: left.cond, right: right.cond };
    left = { cond: op === "||" ? { kind: "or", ...pair } : { kind: "and", ...pair }, afterPos: right.afterPos };
  }
}

function readUnary(L: SliceLexer, pos: number, ctx: CondReadCtx): CondRead {
  const p = skipBlank(L.text, pos);
  if (L.text[p] === "!") {
    const q = skipBlank(L.text, p + 1);
    if (L.text[q] !== "(") {
      fail(ctx.filePath, '"!" negates a parenthesized group only: write !(<condition>), or use != for one comparison', L.line, L.col + p);
    }
    const g = readGroup(L, q, ctx);
    return g ? { cond: { kind: "not", cond: g.cond }, afterPos: g.afterPos } : null;
  }
  if (L.text[p] === "(") {
    const g = readGroup(L, p, ctx);
    return g ? { cond: { kind: "group", cond: g.cond }, afterPos: g.afterPos } : null;
  }
  return readCompare(L, p, ctx);
}

/** `( <condition> )` from the `(` at `p`; the inner condition and the index past `)`. */
function readGroup(L: SliceLexer, p: number, ctx: CondReadCtx): CondRead {
  const inner = readCondition(L, p + 1, ctx);
  if (!inner) return null;
  const close = skipBlank(L.text, inner.afterPos);
  return L.text[close] === ")" ? { cond: inner.cond, afterPos: close + 1 } : null;
}

/** Text that may follow a condition part: the end, `{`, `)`, `]`, `&&`, or `||`. */
function atPartEnd(text: string, p: number): boolean {
  return p >= text.length || "{)]".includes(text[p]!) || text.startsWith("&&", p) || text.startsWith("||", p);
}

/** One `<subject> [?? <default>] <op> <operand>` comparison from index `pos`. */
function readCompare(L: SliceLexer, pos: number, ctx: CondReadCtx): CondRead {
  const head = L.at(pos, PAIR_MODE);
  if (head?.kind !== "ident") return null;
  const path = readPathHops(L, head, PAIR_MODE);
  if (!path) return null;
  const callRead = readCondCall(L, head, path, ctx.readCall);
  const subject = callRead ? callRead.call.text : path.text;
  let after = callRead ? callRead.afterPos : L.end(path.last);
  // `<subject> ?? <default> <op> …` (optional values): `??` binds tighter than
  // the comparison, so the coalesced value is the subject.
  let coalesce: Coalesce | undefined;
  const maybeOp = L.at(after, PAIR_MODE);
  if (isPunct(maybeOp, "??")) {
    const defTok = L.at(L.end(maybeOp!), PAIR_MODE);
    const def = defTok ? singleTokenDefault(defTok) : null;
    if (!defTok || !def) fail(ctx.filePath, COALESCE_DEFAULT_MSG, maybeOp!.line, maybeOp!.col);
    coalesce = {
      source: subject,
      sourceLoc: { line: head.line, col: head.col },
      opLoc: { line: maybeOp!.line, col: maybeOp!.col },
      default: def,
    };
    after = L.end(defTok);
  }
  const op = L.at(after, PAIR_MODE);
  if (atPartEnd(L.text, skipBlank(L.text, after))) {
    // A bare value (coalesced or not) is not a condition; booleans are compared explicitly.
    const shown = L.text.slice(L.rel(head), after);
    fail(
      ctx.filePath,
      `if needs a comparison: if ${shown} == true { … } for a boolean, or if ${shown} == "value" { … }`,
      head.line,
      head.col,
    );
  }
  if (op?.kind !== "punct" || !COND_OPERATORS.includes(op.text) || L.rel(op) === after) return null;
  const operator = op.text as CondOperator;
  const read = readCondOperand(L, op, ORDERING_OPERATORS.includes(operator), ctx.readCall);
  if (!read) return null;
  checkOperandCompat(ctx.filePath, operator, read.operand, head.line, ctx.anchorCol ?? head.col);
  const cond: CondCompare = {
    subject,
    ...(callRead ? { call: callRead.call } : {}),
    operator,
    operand: read.operand,
    ...(coalesce ? { coalesce } : {}),
  };
  return { cond, afterPos: read.afterPos };
}
