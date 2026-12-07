// Shared `if`-condition primitives: the field-path reader and the operator /
// operand grammar used by both `if <subject> <op> <operand> {` (stmt-control.ts)
// and a list comprehension's `if` filter (comprehension.ts). One definition so
// "what an `if` condition accepts" lives in a single place.

import type { Token } from "./lexer";
import type { SliceLexer, SliceMode } from "./slice-lexer";
import { adjacent, isPunct } from "./body-cursor";
import { fail } from "./core";

export type CondOperator = "==" | "!=" | "=~" | "!~";
export const COND_OPERATORS: readonly string[] = ["==", "!=", "=~", "!~"];

export type CondOperand =
  | { kind: "string_literal"; value: string }
  | { kind: "regex"; source: string };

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

/** Enforce the operator / operand pairing (`==` / `!=` want a string, `=~` / `!~` a regex). */
export function checkOperandCompat(
  filePath: string,
  operator: CondOperator,
  operand: CondOperand,
  line: number,
  col: number,
): void {
  if ((operator === "==" || operator === "!=") && operand.kind === "regex") {
    fail(filePath, `operator "${operator}" requires a string operand ("..."), not a regex`, line, col);
  }
  if ((operator === "=~" || operator === "!~") && operand.kind === "string_literal") {
    fail(filePath, `operator "${operator}" requires a regex operand (/pattern/), not a string`, line, col);
  }
}
