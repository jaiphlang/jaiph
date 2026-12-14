import type { EnvDeclDef, Expr, SourceLoc } from "../types";
import { parseTypeExpr } from "../prompt-schema";
import { CONST_DECL_SHAPE_MESSAGE, decodeQuotedInner, fail, failTypeParse, SINGLE_QUOTE_MESSAGE } from "./core";
import { isPunct, type BodyCursor } from "./body-cursor";
import { readTripleQuoteBlock } from "./triple-quote";
import { createTrivia, type Trivia } from "./trivia";
import { parseLiteralValue } from "./record-literal";
import { annotationEqIndex, rejectLiteralTrailing } from "./const-literal";
import { scanInlineCaptures } from "./validate-string-content";

/** `E_PARSE` for a call, prompt, inline script, comprehension or `??` inside a module-level literal. */
const MODULE_DATA_ONLY_MSG = "a module-level const holds data only; compute the value inside a def";

/** Module-level `const NAME = VALUE` on the line at `at`. */
export function parseEnvDecl(
  cursor: BodyCursor,
  at: number,
  trivia: Trivia = createTrivia(),
): { envDecl: EnvDeclDef; next: number } {
  const filePath = cursor.filePath;
  const lineNo = cursor.lineNo(at);
  const raw = cursor.text(at);
  const toks = cursor.lineTokensOf(at);
  const [kw, nameTok, eqTok] = toks;

  // const NAME: T = { … } | [ … ] — an annotated record / array literal.
  if (kw?.text === "const" && nameTok?.kind === "ident" && isPunct(eqTok, ":")) {
    const eqIdx = annotationEqIndex(toks, 3);
    if (eqIdx < 0) fail(filePath, CONST_DECL_SHAPE_MESSAGE, lineNo, eqTok!.col);
    const annTok = toks[eqIdx]!;
    const parsedType = parseTypeExpr(raw.slice(eqTok!.col, annTok.col - 1).trim());
    if (!parsedType.ok) failTypeParse(filePath, parsedType.code, parsedType.message, lineNo, eqTok!.col + 1);
    const valueTok = toks[eqIdx + 1];
    if (!isPunct(valueTok, "{") && !isPunct(valueTok, "[")) {
      fail(filePath, "a module-level const annotation needs a record or array literal value", lineNo, valueTok?.col ?? annTok.col);
    }
    return parseModuleLiteral(cursor, at, nameTok.text, valueTok!.col, trivia, parsedType.type);
  }

  // const NAME = "value" | """…""" | barevalue
  if (kw?.text !== "const" || nameTok?.kind !== "ident" || !eqTok?.text.startsWith("=")) {
    fail(filePath, CONST_DECL_SHAPE_MESSAGE, lineNo);
  }
  // Exactly one `=` is required after the name; `==` (or any other `=`-operator
  // token) is a const-shape error at the operator's column — same rule as a def
  // body (tryParseConst in stmt-invoke.ts).
  if (eqTok.text !== "=") {
    fail(filePath, CONST_DECL_SHAPE_MESSAGE, lineNo, eqTok.col);
  }
  const name = nameTok.text;
  const loc = { line: lineNo, col: 1 };
  // The value is everything after the `=`.
  const valuePart = raw.slice(eqTok.col).trim();
  const value = toks.slice(3);
  const first = value[0];

  // Record / array literal (single- or multi-line, data only).
  if (isPunct(first, "{") || isPunct(first, "[")) {
    return parseModuleLiteral(cursor, at, name, first!.col, trivia, undefined);
  }

  // Triple-quoted multiline string
  if (first?.text === '"""') {
    const { body, next, closeLine, afterClose } = readTripleQuoteBlock(cursor, at, valuePart);
    if (afterClose.length > 0) {
      fail(filePath, 'unexpected content after closing """ in const declaration', closeLine);
    }
    return {
      envDecl: { name, value: body, loc, wasQuoted: true, tripleQuoted: true },
      next,
    };
  }

  // Double-quoted string (single-line only)
  if (first?.kind === "string") {
    if (value.length > 1) {
      fail(filePath, "unexpected content after closing quote in const declaration", lineNo);
    }
    return {
      envDecl: { name, value: decodeQuotedInner(first.text.slice(1, -1)), loc, wasQuoted: true },
      next: cursor.next(at),
    };
  }
  if (first?.text === '"') {
    fail(filePath, 'multiline strings use triple quotes: const name = """...""""', lineNo);
  }

  if (first?.text.startsWith("'")) {
    fail(filePath, SINGLE_QUOTE_MESSAGE, lineNo);
  }

  // Bare value (rest of line)
  return {
    envDecl: { name, value: valuePart, loc },
    next: cursor.next(at),
  };
}

/**
 * A module-level record / array literal whose opener is at 1-based `col` on the
 * line at `at`: the same literal grammar as a def-level `const`, data only.
 */
function parseModuleLiteral(
  cursor: BodyCursor,
  at: number,
  name: string,
  col: number,
  trivia: Trivia,
  annotation: EnvDeclDef["annotation"],
): { envDecl: EnvDeclDef; next: number } {
  const lineNo = cursor.lineNo(at);
  const { value, next, rest } = parseLiteralValue(cursor, at, col - 1, { line: lineNo, col }, trivia, {
    allowProducing: false,
    dataOnlyMessage: MODULE_DATA_ONLY_MSG,
  });
  rejectLiteralTrailing(cursor.filePath, cursor.lineNo(next - 1), rest);
  rejectNonData(cursor.filePath, value, { line: lineNo, col });
  const literal = value as NonNullable<EnvDeclDef["literal"]>;
  return {
    envDecl: { name, value: "", loc: { line: lineNo, col: 1 }, literal, ...(annotation ? { annotation } : {}) },
    next,
  };
}

/**
 * A comprehension, a `??`, or a `${call()}` capture inside a string of a
 * module-level literal is `E_PARSE` (it is not data). `loc` is the enclosing
 * field (or the const) for a string, which carries no position of its own.
 */
function rejectNonData(filePath: string, value: Expr, loc: SourceLoc): void {
  if (value.kind === "record_lit") {
    for (const f of value.fields) rejectNonData(filePath, f.value, f.loc);
    return;
  }
  if (value.kind === "array_lit") {
    for (const e of value.elements) rejectNonData(filePath, e, value.loc);
    return;
  }
  if (value.kind === "comprehension" || value.kind === "coalesce") {
    const at = value.kind === "comprehension" ? value.loc : value.coalesce.sourceLoc;
    fail(filePath, MODULE_DATA_ONLY_MSG, at.line, at.col);
  }
  if (value.kind === "literal" && value.raw.startsWith('"') && scanInlineCaptures(value.raw).length > 0) {
    fail(filePath, MODULE_DATA_ONLY_MSG, loc.line, loc.col);
  }
}
