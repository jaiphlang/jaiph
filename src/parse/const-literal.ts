// Record / array literal and annotated-const parse glue (typed-records 5/11).
// Kept apart from `const-rhs.ts` / `stmt-invoke.ts` so each of those stays under
// the analyzability import cap: both reach the literal parser through this one
// module, and the `const name: T = value` form lives here in full.

import type { Expr, SourceLoc, StepDef } from "../types";
import type { Trivia } from "./trivia";
import type { BodyCursor } from "./body-cursor";
import type { Token } from "./lexer";
import { parseTypeExpr } from "../prompt-schema";
import { CONST_DECL_SHAPE_MESSAGE, fail, failTypeParse, isReservedBuiltinName } from "./core";
import { isPunct } from "./body-cursor";
import { parseLiteralValue } from "./record-literal";
import { parseConstRhs } from "./const-rhs";
import { tryParseFold } from "./fold";
import { firstCol, type BlockCtx, type BlockResult } from "./block-ctx";

// Re-exported so the const / return statement handlers reach the fold parser
// through this module (which already imports it), keeping their own import-source
// count within the analyzability cap.
export { tryParseFold } from "./fold";

/**
 * Reject trailing text after a record / array literal. A `catch` / `recover`
 * clause on a literal step is `E_PARSE` (bind the call to its own const); any
 * other trailing content is also rejected.
 */
export function rejectLiteralTrailing(filePath: string, lineNo: number, rest: string): void {
  const t = rest.trim();
  if (t.length === 0) return;
  if (/^(catch|recover)\b/.test(t)) {
    fail(filePath, "bind the call to its own const to handle its failure", lineNo);
  }
  fail(filePath, "unexpected content after literal", lineNo);
}

/**
 * Parse a `{`- / `[`-led literal value (a `const` right-hand side or a `return`
 * value) whose opener is at 0-based `openPos` on the line at `at`, and reject any
 * trailing content after it.
 */
export function parseConstReturnLiteral(
  cursor: BodyCursor,
  at: number,
  openPos: number,
  loc: SourceLoc,
  trivia: Trivia,
): { value: Expr; next: number } {
  const { value, next, rest } = parseLiteralValue(cursor, at, openPos, loc, trivia, { allowProducing: true });
  rejectLiteralTrailing(cursor.filePath, cursor.lineNo(next - 1), rest);
  return { value, next };
}

/**
 * Parse a `const` right-hand side: a record / array literal when it opens with
 * `{` / `[`, otherwise the general const-value grammar. `col` is the 1-based
 * column of `rhs`. One entry so callers import only this module.
 */
export function parseConstValue(
  cursor: BodyCursor,
  at: number,
  rhs: string,
  lineNo: number,
  col: number,
  name: string,
  trivia: Trivia,
): { value: Expr; next: number } {
  if (rhs.startsWith("{") || rhs.startsWith("[")) {
    return parseConstReturnLiteral(cursor, at, col - 1, { line: lineNo, col }, trivia);
  }
  return parseConstRhs(cursor, at, rhs, lineNo, col, name, trivia);
}

/**
 * Index in `tokens` of the top-level `=` that separates a `const name: T = value`
 * annotation from its value, or -1. Brace / bracket / paren groups inside the
 * type are skipped so the `=` is the binding's, never one inside the type.
 */
export function annotationEqIndex(tokens: readonly Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind !== "punct") continue;
    if (t.text === "{" || t.text === "[" || t.text === "(") depth += 1;
    else if (t.text === "}" || t.text === "]" || t.text === ")") depth -= 1;
    else if (depth === 0 && t.text === "=") return i;
  }
  return -1;
}

/**
 * `const name: type_expr = value` — an annotated const. Purely a compile-time
 * check: the value must be assignable to the declared type, and the binding gets
 * that type. Returns null when the line is not an annotated const.
 */
export function tryParseAnnotatedConst(c: BlockCtx): BlockResult | null {
  const [constTok, nameTok, colonTok] = c.tokens;
  if (constTok!.kind !== "ident" || nameTok?.kind !== "ident" || !isPunct(colonTok, ":")) return null;
  const eqIdx = annotationEqIndex(c.tokens, 3);
  if (eqIdx < 0) {
    fail(c.filePath, CONST_DECL_SHAPE_MESSAGE, c.innerNo, colonTok!.col);
  }
  const eqTok = c.tokens[eqIdx]!;
  const name = nameTok!.text;
  const constCol = constTok!.col;
  if (isReservedBuiltinName(name)) {
    fail(c.filePath, `"${name}" is a reserved builtin record and cannot be used as a const name`, c.innerNo, constCol);
  }
  const annotationText = c.innerRaw.slice(colonTok!.col, eqTok.col - 1).trim();
  const parsedType = parseTypeExpr(annotationText);
  if (!parsedType.ok) {
    failTypeParse(c.filePath, parsedType.code, parsedType.message, c.innerNo, colonTok!.col + 1);
  }
  const rhs = c.innerRaw.trimEnd().slice(eqTok.col).trim();
  if (rhs === "") {
    fail(c.filePath, CONST_DECL_SHAPE_MESSAGE, c.innerNo, eqTok.col);
  }
  const loc: SourceLoc = { line: c.innerNo, col: constCol };
  // const name: T = SOURCE fold (acc: U = init, x) { ... } — a postfix fold value.
  const fold = tryParseFold(c, eqIdx + 1);
  if (fold) {
    return { step: { type: "const", name, value: fold.value, annotation: parsedType.type, loc }, next: fold.next };
  }
  const parsed = parseConstValue(c.cursor, c.at, rhs, c.innerNo, firstCol(c, rhs), name, c.trivia);
  return {
    step: { type: "const", name, value: parsed.value, annotation: parsedType.type, loc },
    next: parsed.next,
  };
}
