/**
 * The Jaiph type model: the `TypeExpr` tree every type position parses into,
 * plus the pure helpers every layer shares (optional unwrapping, the one type
 * printer, reserved field names).
 *
 * Shared, layer-0 leaf (no imports, no I/O). The grammar and its parser live in
 * `src/parse/type-expr.ts`, which reads the main lexer's tokens; no layer parses
 * type text after that. Grammar:
 *
 *   type_expr = base [ "?" ]                               ("?" only where allowed)
 *   base      = scalar | enum | record | array | type_ref
 *   scalar    = "string" | "number" | "boolean"            (keywords)
 *   enum      = STRING { "|" STRING }                       (quoted string literals)
 *   record    = "{" [ field { sep field } [ sep ] ] "}"     sep = "," | newline
 *   field     = IDENT ":" type_expr
 *   array     = "[" base "]"
 *   type_ref  = IDENT | IDENT "." IDENT                     (resolved by the type world)
 *
 * Any name other than the three scalar keywords is a type reference; whether
 * it names a declared type is the type world's question, not the grammar's.
 * (The one naming rule, that a declared type name starts uppercase, is checked
 * on the declaration in `src/parse/type-decl.ts`.)
 *
 * Optionality is one node: `{ kind: "optional", type }` wraps the definite type
 * of a slot that may be absent. It appears only at the top of a record field's
 * type, a def parameter's type, a def return type, and a `fold` accumulator
 * type; the parser rejects it everywhere else.
 */

export type ScalarType = "string" | "number" | "boolean";

/** Where a type is written: its first token. */
export type TypeLoc = { line: number; col: number };

/**
 * A type expression. Records and arrays nest to any depth. `loc` is set on a
 * `type_ref` (an unresolved name is reported at its token) and on the top node
 * of a `returns` type (a wrong shape is reported at the type, not the statement).
 */
export type TypeExpr =
  | { kind: "scalar"; type: ScalarType; loc?: TypeLoc }
  | { kind: "enum"; values: string[]; loc?: TypeLoc }
  | { kind: "record"; fields: TypeField[]; name?: string; loc?: TypeLoc }
  | { kind: "array"; element: TypeExpr; loc?: TypeLoc }
  | { kind: "type_ref"; name: string; alias?: string; loc?: TypeLoc }
  | { kind: "optional"; type: TypeExpr; loc?: TypeLoc };

/** A record field. An optional field's `type` is an `optional` node. */
export type TypeField = { name: string; type: TypeExpr };

/** Back-compat alias: a top-level `returns` field is a record field. */
export type SchemaField = TypeField;

/** The three scalar keywords. Any other name in a type is a type reference. */
export const SCALAR_TYPES: ReadonlySet<string> = new Set(["string", "number", "boolean"]);

/**
 * Field names that are not allowed in any record type or record literal. They
 * name members on `Object.prototype` or the prototype-pollution key, so letting
 * a declared field carry one would make JSON ingress risk mutating an object's
 * prototype. The runtime stays defensive regardless (see `schema.ts`); rejecting
 * them here is the early, legible error.
 */
export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** The `E_VALIDATE` message for a reserved field name. One source for every site. */
export function reservedFieldMessage(name: string): string {
  return `field name "${name}" is reserved`;
}

/** The definite type of a slot and whether the slot is optional (`T?`). */
export function unwrapOptional(t: TypeExpr): { type: TypeExpr; optional: boolean } {
  return t.kind === "optional" ? { type: t.type, optional: true } : { type: t, optional: false };
}

/** Names of the parameters whose type is optional (`x: T?`), in declaration order. */
export function optionalParamNames(paramTypes: Record<string, TypeExpr> | undefined): string[] {
  return Object.entries(paramTypes ?? {}).filter(([, t]) => t.kind === "optional").map(([name]) => name);
}

/** The source spelling of a string literal in a type: `"a"`, with `"` escaped. */
function quoteEnumValue(v: string): string {
  return `"${v.replace(/"/g, '\\"')}"`;
}

/**
 * Print a type on one line, in its canonical source spelling (`{ a: string, b:
 * [Item]? }`). The one printer: the formatter, diagnostics and runtime labels
 * all print through it.
 */
export function printType(t: TypeExpr): string {
  if (t.kind === "scalar") return t.type;
  if (t.kind === "enum") return t.values.map(quoteEnumValue).join(" | ");
  if (t.kind === "array") return `[${printType(t.element)}]`;
  if (t.kind === "type_ref") return t.alias !== undefined ? `${t.alias}.${t.name}` : t.name;
  if (t.kind === "optional") return `${printType(t.type)}?`;
  if (t.fields.length === 0) return "{}";
  return `{ ${t.fields.map((f) => `${f.name}: ${printType(f.type)}`).join(", ")} }`;
}
