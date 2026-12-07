// Data-only record / array literals from a token slice (typed-records 5/11).
//
// A record / array literal in a call argument or `send` payload holds data only
// (no calls or prompts anywhere inside), so it needs no cursor: it is parsed
// from the already-lexed tokens, with real line / column from each token. A
// producing field here is `E_PARSE` (bind the call to a const first). Kept apart
// from `record-literal.ts` (the cursor-based const/return parser) so `call-args`
// can reach it without the two forming an import cycle.

import type { Expr, RecordLitField, SourceLoc } from "../types";
import { checkReservedFieldName, fail } from "./core";
import type { Token } from "./lexer";
import { blockBody, dedentTripleQuotedBody, tripleQuoteBodyToRaw, validateInterpolation } from "./triple-quote";

const PRODUCING_IN_DATA_MSG = "bind the call to a const first; calls cannot be nested inside call arguments";

interface TokParser {
  toks: Token[];
  i: number;
  filePath: string;
}

function isPunctTok(t: Token | undefined, text: string): boolean {
  return t?.kind === "punct" && t.text === text;
}

function skipSepToks(p: TokParser): void {
  while (p.i < p.toks.length && (p.toks[p.i]!.kind === "newline" || isPunctTok(p.toks[p.i], ","))) p.i += 1;
}

function failTok(p: TokParser, t: Token | undefined, message: string): never {
  fail(p.filePath, message, t?.line ?? p.toks[0]!.line, t?.col ?? p.toks[0]!.col);
}

function parseDataValueTok(p: TokParser): Expr {
  const t = p.toks[p.i];
  if (t === undefined) failTok(p, undefined, "expected a value in literal");
  const loc: SourceLoc = { line: t.line, col: t.col };
  if (isPunctTok(t, "{")) return parseRecordTok(p, loc);
  if (isPunctTok(t, "[")) return parseArrayTok(p, loc);
  if (t.kind === "string") {
    p.i += 1;
    validateInterpolation(t.text.slice(1, -1), p.filePath, t.line, t.col + 1, "record field");
    return { kind: "literal", raw: t.text };
  }
  if (t.kind === "triple_string") {
    p.i += 1;
    const nl = t.text.indexOf("\n");
    const lastNl = t.text.lastIndexOf("\n");
    const rawBody = nl >= 0 && lastNl > nl ? t.text.slice(nl + 1, lastNl) : "";
    validateInterpolation(rawBody, p.filePath, t.line + 1, 1, "record field");
    return { kind: "literal", raw: tripleQuoteBodyToRaw(dedentTripleQuotedBody(blockBody(t))) };
  }
  if (t.kind === "number") {
    p.i += 1;
    return { kind: "literal", raw: t.text };
  }
  if (t.kind === "script_oneline" || t.kind === "script_fenced") failTok(p, t, PRODUCING_IN_DATA_MSG);
  if (t.kind === "ident") {
    // `prompt` / `match` / `async <call>` are producing forms — a data-only
    // literal holds no calls (an `async` field fans out only in a const / return).
    if (t.text === "prompt" || t.text === "match" || t.text === "async") failTok(p, t, PRODUCING_IN_DATA_MSG);
    if (t.text === "true" || t.text === "false") {
      p.i += 1;
      return { kind: "literal", raw: t.text };
    }
    // A bare / dotted reference: ident ('.' ident)*. A following `(` is a call.
    let raw = t.text;
    p.i += 1;
    while (isPunctTok(p.toks[p.i], ".") && p.toks[p.i + 1]?.kind === "ident") {
      raw += "." + p.toks[p.i + 1]!.text;
      p.i += 2;
    }
    if (isPunctTok(p.toks[p.i], "(")) failTok(p, t, PRODUCING_IN_DATA_MSG);
    return { kind: "literal", raw };
  }
  failTok(p, t, "invalid literal value; a call argument / send payload holds data only");
}

function parseRecordTok(p: TokParser, loc: SourceLoc): Expr {
  p.i += 1; // consume {
  const fields: RecordLitField[] = [];
  const seen = new Set<string>();
  for (;;) {
    skipSepToks(p);
    const t = p.toks[p.i];
    if (t === undefined) failTok(p, undefined, "unterminated record literal; close it with '}'");
    if (isPunctTok(t, "}")) {
      p.i += 1;
      return { kind: "record_lit", fields, loc };
    }
    if (t.kind !== "ident") failTok(p, t, "expected a field name in record literal");
    const name = t.text;
    const fieldLoc: SourceLoc = { line: t.line, col: t.col };
    checkReservedFieldName(p.filePath, name, fieldLoc.line, fieldLoc.col);
    p.i += 1;
    if (!isPunctTok(p.toks[p.i], ":")) failTok(p, p.toks[p.i], `expected ':' after field "${name}"`);
    p.i += 1;
    if (seen.has(name)) failTok(p, t, `duplicate field "${name}" in record literal`);
    seen.add(name);
    fields.push({ name, value: parseDataValueTok(p), loc: fieldLoc });
  }
}

function parseArrayTok(p: TokParser, loc: SourceLoc): Expr {
  p.i += 1; // consume [
  const elements: Expr[] = [];
  for (;;) {
    skipSepToks(p);
    const t = p.toks[p.i];
    if (t === undefined) failTok(p, undefined, "unterminated array literal; close it with ']'");
    if (isPunctTok(t, "]")) {
      p.i += 1;
      return { kind: "array_lit", elements, loc };
    }
    elements.push(parseDataValueTok(p));
  }
}

/**
 * Parse a data-only record / array literal from a `{`- or `[`-led token slice
 * (a call argument or `send` payload). Returns the `record_lit` / `array_lit`
 * Expr; a producing field is `E_PARSE`.
 */
export function parseDataLiteralTokens(toks: Token[], filePath: string): Expr {
  const p: TokParser = { toks, i: 0, filePath };
  const value = parseDataValueTok(p);
  skipSepToks(p);
  if (p.i < p.toks.length) failTok(p, p.toks[p.i], "unexpected content after literal");
  return value;
}
