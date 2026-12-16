// The type grammar's one parser. Every type position (`type` declarations, def
// parameters and return types, `const` annotations, `fold` accumulators,
// channel payloads, every `returns`) hands it the main lexer's tokens, so each
// error points at the exact token. The grammar and the `TypeExpr` tree are
// documented in `src/prompt-schema.ts`.
//
// A newline token is a field separator inside `{ … }` and spacing inside
// `[ … ]` or after `|`; a caller that reads a type across lines
// (`typeTokensFrom`) stops at the first newline outside brackets.

import type { TypeExpr, TypeField } from "../prompt-schema";
import { RESERVED_FIELD_NAMES, reservedFieldMessage, SCALAR_TYPES } from "../prompt-schema";
import { jaiphError } from "../errors";
import { decodeQuotedInner } from "./core";
import { lex, type Token } from "./lexer";
import { isPunct, type BodyCursor } from "./body-cursor";

/** Message for `T?` where the slot cannot be optional. One source for every site. */
export const BARE_OPTIONAL_MESSAGE = "a type cannot be optional; write ? where the type is used";

type Code = "E_PARSE" | "E_VALIDATE";

interface P {
  filePath: string;
  toks: Token[];
  i: number;
  /** One past the last token the type may use. */
  end: number;
  /** Position reported for "reached the end": just past the last token. */
  endLoc: { line: number; col: number };
}

function failAt(p: P, tok: Token | undefined, code: Code, message: string): never {
  const at = tok ?? p.endLoc;
  throw jaiphError(p.filePath, at.line, at.col, code, message);
}

function peek(p: P): Token | undefined {
  return p.i < p.end ? p.toks[p.i] : undefined;
}

function shown(tok: Token): string {
  return tok.kind === "newline" ? "," : tok.text.slice(0, 40);
}

/** Skip newlines (spacing inside brackets). A comment inside a type is an error. */
function skipNewlines(p: P): void {
  for (let t = peek(p); t && (t.kind === "newline" || t.kind === "comment"); t = peek(p)) {
    if (t.kind === "comment") failAt(p, t, "E_PARSE", "a comment cannot sit inside a type; move it above the declaration");
    p.i += 1;
  }
}

/** Skip field separators: any run of `,` and newlines. */
function skipSeps(p: P): void {
  for (let t = peek(p); t && (isPunct(t, ",") || t.kind === "newline" || t.kind === "comment"); t = peek(p)) {
    if (t.kind === "comment") failAt(p, t, "E_PARSE", "a comment cannot sit inside a type; move it above the declaration");
    p.i += 1;
  }
}

/**
 * A trailing `?` after a type, if present: true when consumed. `T??` (one `??`
 * token, or `?` `?`) is `E_PARSE`.
 */
function scanOptional(p: P): boolean {
  const t = peek(p);
  if (isPunct(t, "??")) failAt(p, t, "E_PARSE", "a type is optional at most once; remove the extra '?'");
  if (!isPunct(t, "?")) return false;
  p.i += 1;
  const again = peek(p);
  if (isPunct(again, "?") || isPunct(again, "??")) {
    failAt(p, again, "E_PARSE", "a type is optional at most once; remove the extra '?'");
  }
  return true;
}

function parseBase(p: P): TypeExpr {
  skipNewlines(p);
  const tok = peek(p);
  if (!tok) failAt(p, undefined, "E_PARSE", "expected a type but reached the end");
  if (isPunct(tok, "{")) return parseRecord(p);
  if (isPunct(tok, "[")) return parseArray(p);
  if (tok.kind === "string") return parseEnum(p);
  if (tok.kind === "ident") return parseName(p);
  if (tok.kind === "other") failAt(p, tok, "E_PARSE", `unexpected character ${JSON.stringify(tok.text.charAt(0))} in type`);
  failAt(p, tok, "E_PARSE", `expected a type, got "${shown(tok)}"`);
}

function parseEnum(p: P): TypeExpr {
  const values = [decodeQuotedInner(p.toks[p.i]!.text.slice(1, -1))];
  p.i += 1;
  while (isPunct(peek(p), "|")) {
    const bar = peek(p)!;
    p.i += 1;
    skipNewlines(p);
    const t = peek(p);
    if (!t || t.kind !== "string") {
      if (!t || isPunct(t, "}") || isPunct(t, "]") || isPunct(t, ",") || isPunct(t, "|")) {
        failAt(p, t ?? bar, "E_PARSE", 'enum has an empty option; list one or more quoted values like "a" | "b"');
      }
      failAt(p, t, "E_PARSE", `enum values must be quoted string literals (e.g. "a" | "b"); got ${shown(t)}`);
    }
    values.push(decodeQuotedInner(t.text.slice(1, -1)));
    p.i += 1;
  }
  return { kind: "enum", values };
}

/** A scalar keyword, or a type reference `Name` / `alias.Name` (resolved later). */
function parseName(p: P): TypeExpr {
  const id = p.toks[p.i]!;
  p.i += 1;
  // A bare identifier followed by `|` is an attempted type-union: say to quote.
  if (isPunct(peek(p), "|")) {
    failAt(p, id, "E_PARSE", `enum values must be quoted string literals (e.g. "a" | "b"); got ${id.text.slice(0, 40)}`);
  }
  if (isPunct(peek(p), ".")) {
    const dot = peek(p)!;
    p.i += 1;
    const nameTok = peek(p);
    if (!nameTok || nameTok.kind !== "ident") {
      failAt(p, nameTok ?? dot, "E_PARSE", `expected a type name after "${id.text}."`);
    }
    p.i += 1;
    return { kind: "type_ref", name: nameTok.text, alias: id.text, loc: { line: id.line, col: id.col } };
  }
  if (SCALAR_TYPES.has(id.text)) return { kind: "scalar", type: id.text as "string" | "number" | "boolean" };
  return { kind: "type_ref", name: id.text, loc: { line: id.line, col: id.col } };
}

function parseArray(p: P): TypeExpr {
  const open = p.toks[p.i]!;
  p.i += 1;
  skipNewlines(p);
  if (isPunct(peek(p), "]")) {
    failAt(p, open, "E_PARSE", "an array needs an element type, e.g. [string] or [{ field: type }]");
  }
  const element = parseBase(p);
  const q = peek(p);
  if (scanOptional(p)) failAt(p, q, "E_VALIDATE", "array elements cannot be optional");
  skipNewlines(p);
  const close = peek(p);
  if (!close) failAt(p, open, "E_PARSE", "unterminated '['; close the array with ']'");
  if (!isPunct(close, "]")) failAt(p, close, "E_PARSE", `expected ']' to close the array, got "${shown(close)}"`);
  p.i += 1;
  return { kind: "array", element };
}

function parseRecord(p: P): TypeExpr {
  const open = p.toks[p.i]!;
  p.i += 1;
  const fields: TypeField[] = [];
  skipNewlines(p);
  for (;;) {
    const tok = peek(p);
    if (!tok) failAt(p, open, "E_PARSE", "unterminated '{'; close the record with '}'");
    if (isPunct(tok, "}")) {
      p.i += 1;
      break;
    }
    if (tok.kind !== "ident") {
      failAt(p, tok, "E_PARSE", `invalid record field: expected "fieldName: type" (got ${shown(tok)})`);
    }
    const name = tok.text;
    if (RESERVED_FIELD_NAMES.has(name)) failAt(p, tok, "E_VALIDATE", reservedFieldMessage(name));
    if (fields.some((f) => f.name === name)) failAt(p, tok, "E_PARSE", `duplicate field "${name}" in record type`);
    p.i += 1;
    const colon = peek(p);
    if (isPunct(colon, "?") || isPunct(colon, "??")) failAt(p, colon, "E_PARSE", "optional is written on the type: name: T?");
    // Reported at the name the message quotes: when a record runs on into the
    // next declaration, that is the first token that does not belong to it.
    if (!isPunct(colon, ":")) failAt(p, tok, "E_PARSE", `invalid record field: expected "fieldName: type" (got ${name})`);
    p.i += 1;
    const base = parseBase(p);
    fields.push({ name, type: scanOptional(p) ? { kind: "optional", type: base } : base });
    const after = peek(p);
    if (!after) failAt(p, open, "E_PARSE", "unterminated '{'; close the record with '}'");
    if (isPunct(after, "}")) {
      p.i += 1;
      break;
    }
    if (isPunct(after, ",") || after.kind === "newline" || after.kind === "comment") {
      skipSeps(p);
      continue;
    }
    if (isPunct(after, "[")) {
      failAt(p, after, "E_PARSE", "postfix [] is not supported; write an array as [type], e.g. [string]");
    }
    failAt(p, after, "E_PARSE", `expected ',' or '}' after field "${name}", got "${shown(after)}"`);
  }
  return { kind: "record", fields };
}

/** Where a trailing `T?` is allowed on the type being parsed. */
export type OptionalRule = "allow" | "reject";

/**
 * Parse one type from `toks[from]`, stopping at the first token that cannot
 * continue it (at most `end`, default the array's end). A trailing `?` wraps
 * the result in an `optional` node when `optional` is `"allow"`; otherwise it is
 * `E_VALIDATE` (`BARE_OPTIONAL_MESSAGE`). Returns the type and the index of the
 * first token after it.
 */
export function parseTypeAt(
  filePath: string,
  toks: Token[],
  from: number,
  optional: OptionalRule,
  end = toks.length,
): { type: TypeExpr; next: number } {
  const last = toks[Math.min(end, toks.length) - 1] ?? toks[from];
  const endLoc = last ? { line: last.line, col: last.col + last.text.length } : { line: 1, col: 1 };
  const p: P = { filePath, toks, i: from, end, endLoc };
  const base = parseBase(p);
  const q = peek(p);
  if (!scanOptional(p)) return { type: base, next: p.i };
  if (optional === "reject") failAt(p, q, "E_VALIDATE", BARE_OPTIONAL_MESSAGE);
  return { type: { kind: "optional", type: base }, next: p.i };
}

/**
 * Parse a type that must fill `toks[from, end)` exactly (an annotation between
 * `:` and `=`, a parameter type). A token left over is `E_PARSE` at that token.
 */
export function parseTypeSpan(
  filePath: string,
  toks: Token[],
  from: number,
  end: number,
  optional: OptionalRule,
): TypeExpr {
  const { type, next } = parseTypeAt(filePath, toks, from, optional, end);
  if (next < end) {
    const t = toks[next]!;
    throw jaiphError(filePath, t.line, t.col, "E_PARSE", `unexpected "${shown(t)}" after the type`);
  }
  return type;
}

/**
 * The tokens of a type that starts at source offset `offset` and may continue
 * over later lines while a `{` / `[` is open: every token up to the first
 * newline outside brackets (the main lexer, so a bad character fails at its
 * exact position). `next` is the start of the line after the last token read.
 */
export function typeTokensFrom(cursor: BodyCursor, offset: number): { toks: Token[]; next: number } {
  const lineAt = cursor.lineStartAt(offset);
  const toks: Token[] = [];
  let depth = 0;
  let open: Token | undefined;
  // No script tokens: a `'` in a type is the type parser's error to name
  // (single quotes, an unexpected character), not an unterminated script.
  for (const tok of lex(cursor.source, cursor.filePath, {
    start: offset,
    startAt: { line: cursor.lineNo(lineAt), col: offset - lineAt + 1 },
    scripts: false,
  })) {
    if (tok.kind === "newline" && depth <= 0) break;
    if (isPunct(tok, "{") || isPunct(tok, "[")) {
      if (depth === 0) open = tok;
      depth += 1;
    } else if (isPunct(tok, "}") || isPunct(tok, "]")) {
      depth -= 1;
      if (depth === 0 && open && closesOutdented(cursor, open, tok)) cursor.typeClosedOutdented = { kind: open.text === "{" ? "record" : "list", line: open.line, col: open.col };
    }
    toks.push(tok);
  }
  const last = toks[toks.length - 1];
  return { toks, next: cursor.next(last ? cursor.closeOf(last) : lineAt) };
}

/**
 * True when `close` starts a later line left of the indent of the line `open`
 * is on: the shape of a record left open whose `}` is really the enclosing
 * block's. The parse goes on; an unterminated block names `open` as the likely cause.
 */
function closesOutdented(cursor: BodyCursor, open: Token, close: Token): boolean {
  if (close.line === open.line) return false;
  const closeLine = cursor.text(cursor.lineStartAt(close.offset));
  const openLine = cursor.text(cursor.lineStartAt(open.offset));
  const indent = (text: string): number => text.length - text.trimStart().length;
  return indent(closeLine) === close.col - 1 && close.col - 1 < indent(openLine);
}
