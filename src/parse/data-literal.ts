// Data-only record / array literals from a token slice (typed-records 5/11).
//
// A record / array literal in a call argument or `send` payload holds data only
// (no calls or prompts anywhere inside), so it needs no cursor: it is parsed
// from the already-lexed tokens, with real line / column from each token. A
// producing field here is `E_PARSE` (bind the call to a const first). Kept apart
// from `record-literal.ts` (the cursor-based const/return parser) so `call-args`
// can reach it without the two forming an import cycle.

import type { CoalesceDefault, Expr, RecordLitField, SourceLoc } from "../types";
import { checkReservedFieldName, fail } from "./core";
import type { Token } from "./lexer";
import { blockBody, dedentTripleQuotedBody, tripleQuoteBodyToRaw, validateInterpolation } from "./triple-quote";

/** The `E_PARSE` message when a `??` default is not a literal or a name. */
export const COALESCE_DEFAULT_MSG = "?? default must be a literal or a name";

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

/**
 * Parse one data field value / array element, allowing a trailing `<path> ?? <default>`
 * coalesce (optional values). Delegates to `parseDataValueTok`, then — when a `??`
 * token follows — wraps it in a `coalesce` Expr via the shared default grammar.
 */
function parseDataValueCoalesce(p: TokParser): Expr {
  const startTok = p.toks[p.i];
  const value = parseDataValueTok(p);
  if (!isPunctTok(p.toks[p.i], "??")) return value;
  if (value.kind !== "literal") {
    failTok(p, startTok, "?? needs an optional value on the left (a name or a field path)");
  }
  const opTok = p.toks[p.i]!;
  const { def, end } = readCoalesceDefault(p.toks.slice(p.i), p.filePath);
  p.i += end;
  return {
    kind: "coalesce",
    coalesce: {
      source: (value as Extract<Expr, { kind: "literal" }>).raw,
      sourceLoc: { line: startTok!.line, col: startTok!.col },
      opLoc: { line: opTok.line, col: opTok.col },
      default: def,
    },
  };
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
    fields.push({ name, value: parseDataValueCoalesce(p), loc: fieldLoc });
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
    elements.push(parseDataValueCoalesce(p));
  }
}

/**
 * Parse a data-only record / array literal from a `{`- or `[`-led token slice
 * (a call argument or `send` payload). Returns the `record_lit` / `array_lit`
 * Expr; a producing field is `E_PARSE`.
 */
export function parseDataLiteralTokens(toks: Token[], filePath: string): Expr {
  const p: TokParser = { toks, i: 0, filePath };
  // `parseDataValueCoalesce` so a bare `<path> ?? <default>` comprehension element
  // (`[f.owner ?? "-" for f in xs]` as a call argument / send payload) parses here.
  const value = parseDataValueCoalesce(p);
  skipSepToks(p);
  if (p.i < p.toks.length) failTok(p, p.toks[p.i], "unexpected content after literal");
  return value;
}

// --- `??` default-token grammar (shared by every coalesce position) ----------
// Kept here, with `parseDataLiteralTokens`, because a `{ … }` / `[ … ]` default is
// itself a data literal: co-locating the two keeps `coalesce.ts` off an import cycle.

/**
 * Classify a single default token (an `if` / match subject default is one token:
 * a string / number / boolean literal or a bare name). `null` for anything else.
 */
export function singleTokenDefault(tok: Token): CoalesceDefault | null {
  if (tok.kind === "string" || tok.kind === "number") return { kind: "literal", raw: tok.text };
  if (tok.kind === "ident") {
    if (tok.text === "true" || tok.text === "false") return { kind: "literal", raw: tok.text };
    return { kind: "name", name: tok.text };
  }
  return null;
}

/** Parse the `<default>` tokens (right of `??`) into a {@link CoalesceDefault}. */
export function parseCoalesceDefault(toks: Token[], filePath: string, opTok: Token): CoalesceDefault {
  const first = toks[0];
  if (toks.length === 0 || first === undefined) {
    fail(filePath, COALESCE_DEFAULT_MSG, opTok.line, opTok.col);
  }
  if (first.kind === "punct" && (first.text === "{" || first.text === "[")) {
    // A record / array default is parsed as a data literal (no calls / prompts).
    const value = parseDataLiteralTokens(toks, filePath);
    return { kind: "data_lit", value };
  }
  if (toks.length !== 1) {
    fail(filePath, COALESCE_DEFAULT_MSG, first.line, first.col);
  }
  if (first.kind === "string" || first.kind === "number") {
    return { kind: "literal", raw: first.text };
  }
  if (first.kind === "ident") {
    if (first.text === "true" || first.text === "false") return { kind: "literal", raw: first.text };
    return { kind: "name", name: first.text };
  }
  fail(filePath, COALESCE_DEFAULT_MSG, first.line, first.col);
}

/**
 * Read a `?? <default>` that follows an already-parsed source value inside a record
 * / array literal or a comprehension element: `toks[0]` is the `??`, and the default
 * runs to the first top-level field / element boundary (`,` / `}` / `]` / newline)
 * or comprehension keyword (`for` / `if`), or the slice end. Returns the parsed
 * default and `end`, the index in `toks` just past it (the boundary token, if any). A
 * call / multi-token non-literal default is `E_PARSE` via the shared default grammar.
 */
export function readCoalesceDefault(toks: Token[], filePath: string): { def: CoalesceDefault; end: number } {
  const opTok = toks[0]!;
  const defToks: Token[] = [];
  let depth = 0;
  let i = 1;
  for (; i < toks.length; i += 1) {
    const t = toks[i]!;
    const boundary =
      t.kind === "newline" ||
      (t.kind === "punct" && (t.text === "," || t.text === "}" || t.text === "]")) ||
      (t.kind === "ident" && (t.text === "for" || t.text === "if"));
    if (depth === 0 && boundary) break;
    if (t.kind === "punct" && (t.text === "(" || t.text === "{" || t.text === "[" || t.text === "${")) depth += 1;
    else if (t.kind === "punct" && (t.text === ")" || t.text === "}" || t.text === "]")) depth -= 1;
    defToks.push(t);
  }
  return { def: parseCoalesceDefault(defToks, filePath, opTok), end: i };
}
