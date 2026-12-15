import type { TypeRef } from "../types";
import { fail, SINGLE_QUOTE_MESSAGE } from "./core";

/**
 * Shared `returns` clause parsing for the declaration forms (scripts and
 * prompts). A `returns` is written one of two ways, the same everywhere in the
 * language: an unquoted reference to a named type (`returns Config`,
 * `returns lib.Config`), or a double-quoted record schema (`returns "{ … }"`).
 * The quoted string may itself hold an inline record type; a bare `{ … }`
 * without quotes is not a `returns` form.
 */

/**
 * Match an unquoted `returns <TypeName>` / `returns <alias>.<TypeName>` clause.
 * The type name must start with an uppercase letter; the alias (an imported
 * module) may be any identifier. Returns the reference or null (a quoted schema
 * or anything else is handled by the caller's existing paths).
 */
export function matchReturnsTypeRef(trimmed: string): TypeRef | null {
  const m = trimmed.match(/^returns\s+(?:([A-Za-z_][A-Za-z0-9_]*)\.)?([A-Z][A-Za-z0-9_]*)\s*$/);
  if (!m) return null;
  return m[1] !== undefined ? { name: m[2]!, alias: m[1] } : { name: m[2]! };
}

/**
 * Parse a single-line `returns` clause on a script declaration: a type
 * reference, a quoted schema string, or an unquoted list `[T]`. `trimmed` is
 * the already-trimmed text that begins with `returns`. A single-quoted schema or any other shape is
 * `E_PARSE` at (`lineNo`, `col`).
 */
export function parseScriptReturnsClause(
  filePath: string,
  lineNo: number,
  col: number,
  trimmed: string,
): { returns?: string; returnsRef?: TypeRef } {
  const typeRef = matchReturnsTypeRef(trimmed);
  if (typeRef) return { returnsRef: typeRef };
  const m = trimmed.match(/^returns\s+"((?:[^"\\]|\\.)*)"\s*$/);
  if (m) return { returns: m[1]!.replace(/\\"/g, '"') };
  // An unquoted list `returns [T]` (scripts only) is kept as its schema text, the
  // same AST as the quoted `returns "[T]"`; the validator checks its shape.
  const list = trimmed.match(/^returns\s+(\[.*\])\s*$/);
  if (list) return { returns: list[1]! };
  if (/^returns\s+'/.test(trimmed)) {
    fail(filePath, SINGLE_QUOTE_MESSAGE, lineNo, col);
  }
  fail(
    filePath,
    'returns must be a quoted schema, a list or a type name: returns "{ field: type }", returns [T] or returns TypeName',
    lineNo,
    col,
  );
}
