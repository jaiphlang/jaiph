/**
 * The one compile-time assignability check for typed records (typed-records 5/11).
 *
 * Structural assignability: a value of type `S` may be used where `T` is
 * expected when `S` is assignable to `T`. This module owns the table from the
 * design doc's "Assignability" section and nothing else — every typed position
 * (annotated const now; def return types, typed params, typed channels later)
 * calls {@link assignable}. Keep it dependency-free (layer-0 leaf, imports only
 * the type grammar) so each caller gets the same answer.
 *
 * `T` (the target) is always a concrete {@link TypeExpr} with every `type_ref`
 * already expanded. `S` (the source) is an {@link InferType}: a `TypeExpr` plus
 * two literal-only shapes the grammar cannot name — a single string-literal type
 * (`"approve"`, from a source literal, which flows into `string` or an enum that
 * contains it) and the empty-array literal `[]` (assignable to every array
 * type). Named-type references in `S` are expanded by the caller before it gets
 * here.
 */

import { unwrapOptional, type ScalarType, type TypeExpr, type TypeField } from "../prompt-schema";

/** A field of an inferred record literal. */
export interface InferField {
  name: string;
  optional: boolean;
  type: InferType;
}

/**
 * The type of a source value, as the assignability check sees it. A superset of
 * {@link TypeExpr}: `scalar` / `enum` / `record` / `array` carry the same meaning
 * (with nested `InferType`), plus `string_lit` for a bare source string literal
 * and `empty_array` for `[]`. `type_ref` is never present (expanded upstream).
 */
export type InferType =
  | { kind: "scalar"; type: ScalarType }
  | { kind: "string_lit"; value: string }
  | { kind: "enum"; values: string[] }
  | { kind: "record"; fields: InferField[] }
  | { kind: "array"; element: InferType }
  | { kind: "empty_array" };

/** Lift a concrete {@link TypeExpr} (no `type_ref`) into an {@link InferType}. */
export function widen(t: TypeExpr): InferType {
  if (t.kind === "scalar") return { kind: "scalar", type: t.type };
  if (t.kind === "enum") return { kind: "enum", values: t.values };
  if (t.kind === "array") return { kind: "array", element: widen(t.element) };
  if (t.kind === "optional") return widen(t.type);
  if (t.kind === "record") return { kind: "record", fields: widenFields(t.fields) };
  // type_ref should have been expanded; treat as an opaque string so a stray one
  // never crashes the checker (the validator reports the unresolved ref itself).
  return { kind: "scalar", type: "string" };
}

/** Name a source type the way an error reads ("got string" / "got an object"). */
function describeSource(s: InferType): string {
  if (s.kind === "string_lit" || s.kind === "enum") return "string";
  if (s.kind === "scalar") return s.type;
  if (s.kind === "record") return "an object";
  return "an array";
}

/** Name a target type the way an error reads ("expected string" / "expected an object"). */
function describeTarget(t: TypeExpr): string {
  if (t.kind === "scalar") return t.type;
  if (t.kind === "enum") return `one of ${t.values.map((v) => `"${v}"`).join(" | ")}`;
  if (t.kind === "record") return "an object";
  if (t.kind === "array") return "an array";
  if (t.kind === "optional") return describeTarget(t.type);
  return t.alias ? `${t.alias}.${t.name}` : t.name;
}

export type AssignResult = { ok: true } | { ok: false; message: string };

function fail(path: string, message: string): AssignResult {
  return { ok: false, message: path ? `${path}: ${message}` : message };
}

function expected(path: string, target: TypeExpr, source: InferType): AssignResult {
  return fail(path, `expected ${describeTarget(target)}, got ${describeSource(source)}`);
}

/**
 * Is `source` assignable to `target`? On failure the message names the offending
 * field path (`changes[1].note: expected string, got number`), empty at the root.
 * Each row of the design's assignability table is one branch below.
 */
export function assignable(source: InferType, target: TypeExpr, path = ""): AssignResult {
  // An optional slot accepts a value of its definite type.
  if (target.kind === "optional") return assignable(source, target.type, path);
  // `[]` fills any array; nothing else fills an array via this clause.
  if (source.kind === "empty_array") {
    return target.kind === "array" ? { ok: true } : expected(path, target, source);
  }

  // string literal "x": into `string`, or an enum that contains "x".
  if (source.kind === "string_lit") {
    if (target.kind === "scalar" && target.type === "string") return { ok: true };
    if (target.kind === "enum") {
      return target.values.includes(source.value)
        ? { ok: true }
        : fail(path, `"${source.value}" is not one of ${target.values.map((v) => `"${v}"`).join(" | ")}`);
    }
    return expected(path, target, source);
  }

  if (source.kind === "scalar") {
    return target.kind === "scalar" && target.type === source.type ? { ok: true } : expected(path, target, source);
  }

  // enum: into `string`, or an enum that contains every literal of the source.
  if (source.kind === "enum") {
    if (target.kind === "scalar" && target.type === "string") return { ok: true };
    if (target.kind === "enum") {
      const missing = source.values.find((v) => !target.values.includes(v));
      return missing === undefined
        ? { ok: true }
        : fail(path, `"${missing}" is not one of ${target.values.map((v) => `"${v}"`).join(" | ")}`);
    }
    return expected(path, target, source);
  }

  if (source.kind === "array") {
    if (target.kind !== "array") return expected(path, target, source);
    return assignable(source.element, target.element, `${path}[]`);
  }

  // record: target is a record; every required target field is present; the
  // source has no field the target lacks; each present field is assignable.
  if (source.kind === "record") {
    if (target.kind !== "record") return expected(path, target, source);
    const srcByName = new Map(source.fields.map((f) => [f.name, f]));
    const targetNames = new Set(target.fields.map((f) => f.name));
    for (const extra of source.fields) {
      if (!targetNames.has(extra.name)) {
        return fail(path, `unexpected field "${extra.name}"`);
      }
    }
    for (const tf of target.fields) {
      const sf = srcByName.get(tf.name);
      const fp = path ? `${path}.${tf.name}` : tf.name;
      if (sf === undefined) {
        if (unwrapOptional(tf.type).optional) continue;
        return fail(path, `missing required field "${tf.name}"`);
      }
      const r = assignable(sf.type, tf.type, fp);
      if (!r.ok) return r;
    }
    return { ok: true };
  }

  return expected(path, target, source);
}

/** A {@link TypeField} list as {@link InferField}s (used when a source is a named type). */
export function widenFields(fields: TypeField[]): InferField[] {
  return fields.map((f) => {
    const { type, optional } = unwrapOptional(f.type);
    return { name: f.name, optional, type: widen(type) };
  });
}
