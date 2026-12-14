// Shared `if`-condition primitives: the field-path reader and the operator /
// operand grammar used by both `if <subject> <op> <operand> {` (stmt-control.ts)
// and a list comprehension's `if` filter (comprehension.ts). One definition so
// "what an `if` condition accepts" lives in a single place.

import type { Token } from "./lexer";
import type { SliceLexer, SliceMode } from "./slice-lexer";
import { adjacent, isPunct } from "./body-cursor";
import { fail } from "./core";
import type { CondOperand, CondOperator } from "../types";

export type { CondOperand, CondOperator } from "../types";
export const COND_OPERATORS: readonly string[] = ["==", "!=", "=~", "!~", "<", "<=", ">", ">="];
/** The numeric ordering operators (both operands must be `number`). */
export const ORDERING_OPERATORS: readonly string[] = ["<", "<=", ">", ">="];

/** Operand position reads a regex (after `=~` / `!~`) or a `"string"`; a bare `/` opens a regex. */
const OPERAND_MODE: SliceMode = { regex: true, triple: "pair" };
/** A numeric literal operand: integer / decimal, optionally negative. */
const NUMBER_OPERAND_RE = /^(\s*)(-?[0-9]+(?:\.[0-9]+)?)/;

/**
 * Read a field path from `base` through its adjacent `.field`, `[index]`, and
 * terminal `.join(sep)` hops (array indexing / length / join). Returns the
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
      // `.join(sep)` is a terminal array-join hop carrying a quoted-string or name
      // separator; `.join` with no `(` stays an ordinary field hop (record field).
      const open = L.at(L.end(field), mode);
      if (field.text === "join" && isPunct(open, "(") && adjacent(field, open!)) {
        const septok = L.at(L.end(open!), mode);
        if (!septok || (septok.kind !== "string" && septok.kind !== "ident") || !adjacent(open!, septok)) return null;
        const close = L.at(L.end(septok), mode);
        if (!isPunct(close, ")") || !adjacent(septok, close!)) return null;
        text += `.join(${septok.text})`;
        last = close!;
        continue;
      }
      text += `.${field.text}`;
      last = field;
      continue;
    }
    if (isPunct(sep, "[") && adjacent(last, sep!)) {
      const idx = L.at(L.end(sep!), mode);
      if (!idx || (idx.kind !== "ident" && idx.kind !== "number") || !adjacent(sep!, idx)) return null;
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

/** Turn a raw operand token's text (`"…"` or `/…/`) into its typed operand. */
export function operandFromRaw(rawOperand: string): CondOperand {
  return rawOperand.startsWith('"')
    ? { kind: "string_literal", value: rawOperand.slice(1, -1) }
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
export function readCondOperand(L: SliceLexer, op: Token, allowRef: boolean): { operand: CondOperand; afterPos: number } | null {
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
  // A `number`-typed name / field path (typed by the validator); ordering only.
  if (allowRef && tok.kind === "ident") {
    const path = readPathHops(L, tok, { triple: "pair" });
    if (!path) return null;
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
  const isNumber = operand.kind === "number" || operand.kind === "number_ref";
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
