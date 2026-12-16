import { printType, type TypeExpr } from "../prompt-schema";
import { decodeQuotedInner, fail, SINGLE_QUOTE_MESSAGE } from "./core";
import { tokenize, type Token } from "./lexer";
import type { BodyCursor } from "./body-cursor";
import { parseTypeAt, typeTokensFrom } from "./type-expr";

/**
 * The one `returns` clause, shared by scripts, `import script`, named prompts
 * and prompt steps: `returns <type_expr>`, the same unquoted grammar as `type`
 * and `def f(): T` (`returns { status: "a" | "b" }`, `returns [Item]`,
 * `returns Review`). What a prompt or script may return (a record; a script may
 * also return a list) is the validator's rule, not the grammar's.
 */

/**
 * The removed quoted form `returns "…"`: `E_PARSE` with the unquoted spelling
 * as a one-line hint. The decoded text is parsed as a type and printed back
 * (`printType`), so comments drop out and newline-separated fields gain their
 * commas; text that does not parse as a type gets the generic rewrite advice.
 */
function quotedReturnsMessage(filePath: string, inner: string): string {
  const head = "returns takes an unquoted type, not a string:";
  const text = decodeQuotedInner(inner);
  if (text.trim() === "") return `${head} returns { field: type }`;
  try {
    const toks = tokenize(text, filePath).filter((t) => t.kind !== "comment");
    const { type, next } = parseTypeAt(filePath, toks, 0, "reject");
    if (toks.slice(next).every((t) => t.kind === "newline")) return `${head} returns ${printType(type)}`;
  } catch {
    // Not a valid type either: fall through to the generic advice.
  }
  return `${head} drop the quotes around the type and write each \\" as "`;
}

/**
 * Parse the clause from tokens: `toks[at]` is the `returns` keyword. Returns
 * the type and the index of the first token after it. A quoted string
 * (`returns "{ … }"`) or a single-quoted one is `E_PARSE` at that token.
 */
export function parseReturnsTokens(filePath: string, toks: Token[], at: number): { returns: TypeExpr; next: number } {
  const kw = toks[at]!;
  const first = toks[at + 1];
  if (!first || first.kind === "comment" || first.kind === "newline") {
    fail(filePath, "returns needs a type: returns { field: type }, returns [T] or returns TypeName", kw.line, kw.col);
  }
  if (first.kind === "string" || first.kind === "triple_string") {
    fail(filePath, quotedReturnsMessage(filePath, first.text.replace(/^"+|"+$/g, "")), first.line, first.col);
  }
  if (first.kind === "script_oneline" || first.text.startsWith("'")) {
    fail(filePath, SINGLE_QUOTE_MESSAGE, first.line, first.col);
  }
  const { type, next } = parseTypeAt(filePath, toks, at + 1, "reject");
  // The type's own position, so a wrong shape (not a record) is reported there.
  return { returns: { ...type, loc: { line: first.line, col: first.col } }, next };
}

/**
 * A `returns` clause whose keyword starts at source offset `offset`. A record
 * type may continue over later lines while a `{` / `[` is open; a trailing `#`
 * comment may follow it. Returns the type and the position after its last line.
 * In a record-literal field (`inField`), a `,` or `}` after the type ends it
 * and is returned as `rest` (the rest of that line) for the literal reader.
 */
export function parseReturnsAt(
  cursor: BodyCursor,
  offset: number,
  inField = false,
): { returns: TypeExpr; next: number; rest?: string } {
  const filePath = cursor.filePath;
  // A quoted schema may have spanned lines; name the fix before the lexer
  // reports an unterminated string.
  const afterKw = cursor.source.slice(offset + "returns".length);
  const lead = afterKw.length - afterKw.trimStart().length;
  if (afterKw.trimStart().startsWith('"')) {
    const at = offset + "returns".length + lead;
    const lineAt = cursor.lineStartAt(at);
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(cursor.source.slice(at));
    fail(filePath, quotedReturnsMessage(filePath, m ? m[1]! : ""), cursor.lineNo(lineAt), at - lineAt + 1);
  }
  const { toks, next } = typeTokensFrom(cursor, offset);
  const res = parseReturnsTokens(filePath, toks, 0);
  const extra = toks[res.next];
  if (extra && inField && (extra.text === "," || extra.text === "}")) {
    const lineAt = cursor.lineStartAt(extra.offset);
    return { returns: res.returns, next, rest: cursor.text(lineAt).slice(extra.offset - lineAt) };
  }
  if (extra && extra.kind !== "comment") {
    fail(filePath, `unexpected "${extra.text.slice(0, 40)}" after the type`, extra.line, extra.col);
  }
  return { returns: res.returns, next };
}

/** Source offset of the first non-space character of the line at `at`. */
export function lineContentOffset(cursor: BodyCursor, at: number): number {
  const text = cursor.text(at);
  return at + (text.length - text.trimStart().length);
}
