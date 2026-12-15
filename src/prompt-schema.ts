/**
 * The Jaiph type grammar and its parser.
 *
 * Shared, layer-0 leaf (no imports, no I/O). One grammar, one parser, used by:
 *   - the compile-time validator (`src/transpile/validate-prompt-schema.ts`),
 *     which turns a malformed `returns "…"` schema into a diagnostic, and
 *   - the runtime (`src/runtime/kernel/schema.ts` + `node-workflow-runtime.ts`),
 *     which checks and canonicalises the agent's JSON and describes the shape.
 *
 * Grammar (after the `returns` string's `\"` escapes are decoded):
 *   type_expr = scalar | enum | record | array | type_ref
 *   scalar    = "string" | "number" | "boolean"          (case-insensitive)
 *   enum      = STRING { "|" STRING }                     (quoted string literals)
 *   record    = "{" [ field { sep field } [ sep ] ] "}"   sep = "," | newline
 *   field     = IDENT ":" type_expr [ "?" ]
 *   array     = "[" type_expr "]"
 *   type_ref  = TYPE_NAME | IDENT "." TYPE_NAME           TYPE_NAME starts uppercase
 *
 * Optionality is a suffix on the whole type of a record-field slot: `name: T?`.
 * A trailing `?` is meaningful (and accepted) only on a record field. On an array
 * element (`[T?]`) or a bare type (`type X = T?`, `const r: T?`) it is rejected,
 * and the old `name?: T` spelling is an `E_PARSE` error.
 *
 * `type_ref` nodes are returned unresolved; resolving them is the caller's job.
 * A `returns "…"` string must be a record at the top level and must not contain
 * a type reference (see `parseReturnsSchema`); a script's may also be a list
 * `[T]`, whose items may name a type (see `parseScriptReturnsSchema`).
 */

export type ScalarType = "string" | "number" | "boolean";

/** A type expression. Records and arrays nest to any depth. */
export type TypeExpr =
  | { kind: "scalar"; type: ScalarType }
  | { kind: "enum"; values: string[] }
  | { kind: "record"; fields: TypeField[]; name?: string }
  | { kind: "array"; element: TypeExpr }
  | { kind: "type_ref"; name: string; alias?: string };

export type TypeField = { name: string; optional: boolean; type: TypeExpr };

/** Back-compat alias: a top-level `returns` field is a record field. */
export type SchemaField = TypeField;

type ParseError = { code: "E_PARSE" | "E_SCHEMA" | "E_VALIDATE"; message: string };

/**
 * Field names that are not allowed in any record type (`type`, inline annotation,
 * or `returns "{ … }"` string) or record literal. They name members on
 * `Object.prototype` or the prototype-pollution key, so letting a declared field
 * carry one would make JSON ingress risk mutating an object's prototype. The
 * runtime stays defensive regardless (see `schema.ts`); rejecting them here is the
 * early, legible error.
 */
export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** The `E_VALIDATE` message for a reserved field name. One source for every site. */
export function reservedFieldMessage(name: string): string {
  return `field name "${name}" is reserved`;
}

export type TypeExprResult = { ok: true; type: TypeExpr } | ({ ok: false } & ParseError);
export type ParseResult = { ok: true; fields: TypeField[] } | ({ ok: false } & ParseError);

const SCALARS = new Set<string>(["string", "number", "boolean"]);

function isTypeName(s: string): boolean {
  return /^[A-Z]/.test(s);
}

// ── Tokeniser ────────────────────────────────────────────────────────────────
// `,` and newline both become a single `sep` token: in this grammar a comma only
// ever separates record fields, exactly like a newline, so unifying them keeps
// the parser's separator handling in one place.

type Token =
  | { t: "{" } | { t: "}" } | { t: "[" } | { t: "]" }
  | { t: ":" } | { t: "|" } | { t: "?" } | { t: "." } | { t: "sep" }
  | { t: "str"; value: string }
  | { t: "ident"; value: string };

type LexResult = { ok: true; tokens: Token[] } | ({ ok: false } & ParseError);

function lex(src: string): LexResult {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\r") {
      i += 1;
    } else if (c === "\n" || c === ",") {
      tokens.push({ t: "sep" });
      i += 1;
    } else if (c === "{" || c === "}" || c === "[" || c === "]" || c === ":" || c === "|" || c === "?" || c === ".") {
      tokens.push({ t: c });
      i += 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += 1;
      if (j >= src.length) {
        return { ok: false, code: "E_PARSE", message: 'unterminated string literal; close it with a quote like "value"' };
      }
      tokens.push({ t: "str", value: src.slice(i + 1, j) });
      i = j + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j += 1;
      tokens.push({ t: "ident", value: src.slice(i, j) });
      i = j;
    } else {
      return { ok: false, code: "E_PARSE", message: `unexpected character ${JSON.stringify(c)} in type` };
    }
  }
  return { ok: true, tokens };
}

function tokenText(t: Token): string {
  if (t.t === "ident") return t.value;
  if (t.t === "str") return `"${t.value}"`;
  if (t.t === "sep") return ",";
  return t.t;
}

// ── Recursive-descent parser ─────────────────────────────────────────────────

type P = { toks: Token[]; i: number };

function peek(p: P): Token | undefined {
  return p.toks[p.i];
}

function skipSeps(p: P): void {
  while (p.toks[p.i]?.t === "sep") p.i += 1;
}

type OptionalSuffix = { optional: boolean } | ParseError;

/**
 * Consume a trailing `?` optional suffix after a type, if present. `T??` is an
 * `E_PARSE`. The caller decides whether an optional type is allowed in its slot
 * (a record field allows it; an array element and a bare type do not).
 */
function scanOptionalSuffix(p: P): OptionalSuffix {
  if (peek(p)?.t !== "?") return { optional: false };
  p.i += 1;
  if (peek(p)?.t === "?") {
    return { code: "E_PARSE", message: "a type is optional at most once; remove the extra '?'" };
  }
  return { optional: true };
}

function parseType(p: P): TypeExprResult {
  skipSeps(p);
  const tok = peek(p);
  if (!tok) return { ok: false, code: "E_PARSE", message: "expected a type but reached the end" };
  if (tok.t === "{") return parseRecord(p);
  if (tok.t === "[") return parseArray(p);
  if (tok.t === "str") return parseEnum(p);
  if (tok.t === "ident") return parseIdentType(p);
  return { ok: false, code: "E_PARSE", message: `expected a type, got "${tokenText(tok)}"` };
}

function parseEnum(p: P): TypeExprResult {
  const first = p.toks[p.i] as Extract<Token, { t: "str" }>;
  p.i += 1;
  const values = [first.value];
  while (peek(p)?.t === "|") {
    p.i += 1; // consume |
    skipSeps(p);
    const t = peek(p);
    if (!t || t.t !== "str") {
      if (!t || t.t === "}" || t.t === "]" || t.t === "sep" || t.t === "|") {
        return { ok: false, code: "E_PARSE", message: 'enum has an empty option; list one or more quoted values like "a" | "b"' };
      }
      return {
        ok: false,
        code: "E_PARSE",
        message: `enum values must be quoted string literals (e.g. "a" | "b"); got ${tokenText(t).slice(0, 40)}`,
      };
    }
    values.push(t.value);
    p.i += 1;
  }
  return { ok: true, type: { kind: "enum", values } };
}

function parseIdentType(p: P): TypeExprResult {
  const id = p.toks[p.i] as Extract<Token, { t: "ident" }>;
  p.i += 1;
  // A bare identifier followed by `|` is an attempted type-union: say to quote.
  if (peek(p)?.t === "|") {
    return {
      ok: false,
      code: "E_PARSE",
      message: `enum values must be quoted string literals (e.g. "a" | "b"); got ${id.value.slice(0, 40)}`,
    };
  }
  // `alias.Name` imported type reference.
  if (peek(p)?.t === ".") {
    p.i += 1;
    const nameTok = peek(p);
    if (!nameTok || nameTok.t !== "ident") {
      return { ok: false, code: "E_PARSE", message: `expected a type name after "${id.value}."` };
    }
    p.i += 1;
    if (!isTypeName(nameTok.value)) {
      return { ok: false, code: "E_PARSE", message: `type name "${nameTok.value}" must start with an uppercase letter` };
    }
    return { ok: true, type: { kind: "type_ref", name: nameTok.value, alias: id.value } };
  }
  const lower = id.value.toLowerCase();
  if (SCALARS.has(lower)) return { ok: true, type: { kind: "scalar", type: lower as ScalarType } };
  if (isTypeName(id.value)) return { ok: true, type: { kind: "type_ref", name: id.value } };
  return {
    ok: false,
    code: "E_SCHEMA",
    message: `unsupported type in returns schema: "${id.value}" (only string, number, boolean allowed)`,
  };
}

function parseArray(p: P): TypeExprResult {
  p.i += 1; // consume [
  skipSeps(p);
  if (peek(p)?.t === "]") {
    return { ok: false, code: "E_PARSE", message: "an array needs an element type, e.g. [string] or [{ field: type }]" };
  }
  const el = parseType(p);
  if (!el.ok) return el;
  const opt = scanOptionalSuffix(p);
  if ("code" in opt) return { ok: false, ...opt };
  if (opt.optional) return { ok: false, code: "E_VALIDATE", message: "array elements cannot be optional" };
  skipSeps(p);
  const close = peek(p);
  if (!close) return { ok: false, code: "E_PARSE", message: "unterminated '['; close the array with ']'" };
  if (close.t !== "]") {
    return { ok: false, code: "E_PARSE", message: `expected ']' to close the array, got "${tokenText(close)}"` };
  }
  p.i += 1; // consume ]
  return { ok: true, type: { kind: "array", element: el.type } };
}

function parseRecord(p: P): TypeExprResult {
  p.i += 1; // consume {
  const fields: TypeField[] = [];
  skipSeps(p);
  for (;;) {
    const tok = peek(p);
    if (!tok) return { ok: false, code: "E_PARSE", message: "unterminated '{'; close the record with '}'" };
    if (tok.t === "}") {
      p.i += 1;
      break;
    }
    if (tok.t !== "ident") {
      return {
        ok: false,
        code: "E_SCHEMA",
        message: `invalid returns schema entry: expected "fieldName: type" (got ${tokenText(tok).slice(0, 40)}...)`,
      };
    }
    const name = tok.value;
    if (RESERVED_FIELD_NAMES.has(name)) {
      return { ok: false, code: "E_VALIDATE", message: reservedFieldMessage(name) };
    }
    p.i += 1;
    if (peek(p)?.t === "?") {
      return { ok: false, code: "E_PARSE", message: "optional is written on the type: name: T?" };
    }
    if (peek(p)?.t !== ":") {
      return {
        ok: false,
        code: "E_SCHEMA",
        message: `invalid returns schema entry: expected "fieldName: type" (got ${name.slice(0, 40)}...)`,
      };
    }
    p.i += 1; // consume :
    const typeRes = parseType(p);
    if (!typeRes.ok) return typeRes;
    const opt = scanOptionalSuffix(p);
    if ("code" in opt) return { ok: false, ...opt };
    fields.push({ name, optional: opt.optional, type: typeRes.type });
    const after = peek(p);
    if (!after) return { ok: false, code: "E_PARSE", message: "unterminated '{'; close the record with '}'" };
    if (after.t === "}") {
      p.i += 1;
      break;
    }
    if (after.t === "sep") {
      skipSeps(p);
      continue;
    }
    if (after.t === "[") {
      return { ok: false, code: "E_PARSE", message: "postfix [] is not supported; write an array as [type], e.g. [string]" };
    }
    return { ok: false, code: "E_PARSE", message: `expected ',' or '}' after field "${name}", got "${tokenText(after)}"` };
  }
  return { ok: true, type: { kind: "record", fields } };
}

function endOfTokens(p: P): ParseError | null {
  skipSeps(p);
  if (p.i < p.toks.length) {
    return { code: "E_PARSE", message: `unexpected "${tokenText(p.toks[p.i]!)}" after the type` };
  }
  return null;
}

/** Parse any `type_expr`. `type_ref` nodes are returned unresolved. */
export function parseTypeExpr(raw: string): TypeExprResult {
  const lexed = lex(raw);
  if (!lexed.ok) return lexed;
  const p: P = { toks: lexed.tokens, i: 0 };
  const res = parseType(p);
  if (!res.ok) return res;
  const opt = scanOptionalSuffix(p);
  if ("code" in opt) return { ok: false, ...opt };
  if (opt.optional) {
    return { ok: false, code: "E_VALIDATE", message: "a type cannot be optional; write ? where the type is used" };
  }
  const trailing = endOfTokens(p);
  if (trailing) return { ok: false, ...trailing };
  return res;
}

/**
 * Parse a def return type (`def f(): T` / `def f(): T?`), where a trailing `?`
 * is allowed and means the def returns an optional value (optional values). The
 * suffix is reported via `optional`; `T??` is still `E_PARSE`. Other bare-type
 * positions (`const r: T`) reject optional via {@link parseTypeExpr}.
 */
export function parseDefReturnType(
  raw: string,
): { ok: true; type: TypeExpr; optional: boolean } | ({ ok: false } & ParseError) {
  const lexed = lex(raw);
  if (!lexed.ok) return lexed;
  const p: P = { toks: lexed.tokens, i: 0 };
  const res = parseType(p);
  if (!res.ok) return res;
  const opt = scanOptionalSuffix(p);
  if ("code" in opt) return { ok: false, ...opt };
  const trailing = endOfTokens(p);
  if (trailing) return { ok: false, ...trailing };
  return { ok: true, type: res.type, optional: opt.optional };
}

function hasTypeRef(t: TypeExpr): boolean {
  if (t.kind === "type_ref") return true;
  if (t.kind === "array") return hasTypeRef(t.element);
  if (t.kind === "record") return t.fields.some((f) => hasTypeRef(f.type));
  return false;
}

/**
 * Parse a `returns` schema string. It must be a record at the top level and may
 * not contain a type reference. On failure, `code` tells the compiler which
 * Jaiph error code to raise and `message` says what to change.
 */
export function parseReturnsSchema(raw: string): ParseResult {
  if (raw.trim().length === 0) {
    return { ok: false, code: "E_SCHEMA", message: "returns schema cannot be empty" };
  }
  const parsed = parseTypeExpr(raw);
  if (!parsed.ok) return parsed;
  if (parsed.type.kind !== "record") {
    return { ok: false, code: "E_PARSE", message: "a returns schema must be a record like { field: type, … }" };
  }
  if (hasTypeRef(parsed.type)) {
    return {
      ok: false,
      code: "E_PARSE",
      message: "type names are not allowed inside a returns string; declare the type and write returns Name",
    };
  }
  return { ok: true, fields: parsed.type.fields };
}

/**
 * Parse a script's `returns` schema string: a record (the `parseReturnsSchema`
 * rules) or a list `[T]`. A list's items may name a declared type (`[Item]`),
 * which the caller expands: `returns [Item]` has no record-only spelling, so a
 * list is the one schema that may hold a type name.
 */
export function parseScriptReturnsSchema(raw: string): { ok: true; type: TypeExpr } | ({ ok: false } & ParseError) {
  const parsed = raw.trim().startsWith("[") ? parseTypeExpr(raw) : undefined;
  if (parsed !== undefined && !parsed.ok) return parsed;
  if (parsed !== undefined && parsed.type.kind === "array") return { ok: true, type: parsed.type };
  const rec = parseReturnsSchema(raw);
  if (rec.ok) return { ok: true, type: { kind: "record", fields: rec.fields } };
  if (rec.message.startsWith("a returns schema must be a record")) {
    return { ok: false, code: "E_PARSE", message: "a script returns schema must be a record like { field: type, … } or a list like [T]" };
  }
  return rec;
}

/**
 * Top-level field names of a schema, best-effort and never throwing. Used while
 * building lexical scopes to type `${capture.field}` access; a malformed schema
 * is reported separately by `parseReturnsSchema` through the validator.
 */
export function schemaFieldNames(raw: string): string[] {
  const parsed = parseReturnsSchema(raw);
  if (parsed.ok) return parsed.fields.map((f) => f.name);
  const lexed = lex(raw);
  if (!lexed.ok) return [];
  const toks = lexed.tokens;
  const names: string[] = [];
  let depth = 0;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (t.t === "{" || t.t === "[") {
      depth += 1;
    } else if (t.t === "}" || t.t === "]") {
      depth -= 1;
    } else if (depth === 1 && t.t === "ident") {
      if (toks[i + 1]?.t === ":") names.push(t.value);
    }
  }
  return names;
}
