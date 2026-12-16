/**
 * Static type inference for values, used by the annotated-const assignability
 * check (typed-records 5/11) and, later, by every other typed position. Pure: it
 * turns an `Expr` into the {@link InferType} the shared {@link assignable} check
 * compares against a declared type. A record / array literal gets its own
 * anonymous type; a plain string literal keeps its string-literal type (so
 * `"approve"` can fill an enum); a producing value (a typed call / prompt) gets
 * the record it produces, and anything else is `string`.
 *
 * Reference resolution (a bare / dotted field reference's static type) reads the
 * caller's record-type map and the call / prompt resolvers; it never validates,
 * so there is no dependency on the step validators (which keeps this off their
 * import cycle).
 */

import type { Expr, MatchArmDef, MatchExprDef, MatchPatternDef, SourceLoc } from "../types";
import { unwrapOptional, type ScalarType, type TypeExpr } from "../prompt-schema";
import { assignable, type AssignResult, type InferType, type InferField } from "./type-assign";
import { walkFieldPath } from "./validate-field-path";
import { plainRoot } from "./validate-split-hop";
import { FIELD_PATH_SRC, parseFieldPath } from "../field-path";
import { classifyLiteralField } from "../literal-field";

/** Resolvers the inference reads: the record-type map plus call / prompt result types. */
export interface LiteralTypeCtx {
  recordTypes: Map<string, TypeExpr>;
  /** Optional-valued bindings (`name: T?` parameters / optional captures); their
   *  definite type `T` is used when an optional source is inferred (optional values). */
  optionalTypes?: Map<string, TypeExpr>;
  resolveCallType: (ref: string) => TypeExpr | undefined;
  resolvePromptType: (expr: Extract<Expr, { kind: "prompt" }>) => TypeExpr | undefined;
}

export type InferResult = { ok: true; type: InferType } | { ok: false; message: string; loc?: { line: number; col: number } };

const STRING: InferType = { kind: "scalar", type: "string" };

/** The whole-string-interpolation path of `"${a.b}"` / `"${xs[0]}"`, or undefined. */
const WHOLE_INTERP_RE = new RegExp(`^"\\$\\{(${FIELD_PATH_SRC})\\}"$`);
/** The unquoted whole-value reference path of `${a.b}` (a `send ${r} -> ch` payload), or undefined. */
const BARE_INTERP_RE = new RegExp(`^\\$\\{(${FIELD_PATH_SRC})\\}$`);

/** The static type of a bare / dotted reference `path` (a record binding, else `string`). */
function refType(path: string, ctx: LiteralTypeCtx): InferType {
  const { base, hops } = parseFieldPath(path);
  const root = ctx.recordTypes.get(base) ?? ctx.optionalTypes?.get(base) ?? plainRoot(hops);
  if (!root) return STRING;
  if (hops.length === 0) return widen(root);
  const res = walkFieldPath(root, hops, base);
  return res.ok ? widen(res.leaf) : STRING;
}

/** Lift a concrete {@link TypeExpr} into an {@link InferType}. */
function widen(t: TypeExpr): InferType {
  if (t.kind === "scalar") return { kind: "scalar", type: t.type };
  if (t.kind === "enum") return { kind: "enum", values: t.values };
  if (t.kind === "array") return { kind: "array", element: widen(t.element) };
  if (t.kind === "optional") return widen(t.type);
  if (t.kind === "record") {
    return {
      kind: "record",
      fields: t.fields.map((f) => {
        const { type, optional } = unwrapOptional(f.type);
        return { name: f.name, optional, type: widen(type) };
      }),
    };
  }
  return STRING;
}

/** Infer the static type of any `Expr` value. */
export function inferExprType(expr: Expr, ctx: LiteralTypeCtx): InferResult {
  if (expr.kind === "record_lit" || expr.kind === "array_lit") return inferLiteralType(expr, ctx);
  if (expr.kind === "call") {
    const t = ctx.resolveCallType(expr.callee.value);
    return { ok: true, type: t ? widen(t) : STRING };
  }
  if (expr.kind === "prompt") {
    const t = ctx.resolvePromptType(expr);
    return { ok: true, type: t ? widen(t) : STRING };
  }
  if (expr.kind === "match") return { ok: true, type: matchArmsType(expr.match, ctx).type };
  if (expr.kind === "inline_script" || expr.kind === "shell" || expr.kind === "bare_ref") {
    return { ok: true, type: STRING };
  }
  if (expr.kind === "coalesce") {
    // `source ?? default` is definite of the source's declared type (optional
    // values). The default-assignability check lives in the coalesce validator.
    return { ok: true, type: refType(expr.coalesce.source, ctx) };
  }
  if (expr.kind === "comprehension") return inferComprehensionType(expr, ctx);
  // `<source> fold (acc: T = …, x) { … }` is a value of the accumulator type `T`.
  if (expr.kind === "fold") return { ok: true, type: widen(expr.accType) };
  // literal
  const whole = WHOLE_INTERP_RE.exec(expr.raw);
  if (whole) return { ok: true, type: refType(whole[1]!, ctx) };
  // `send ${r} -> ch`: an unquoted whole-value reference keeps the binding's type.
  const bare = BARE_INTERP_RE.exec(expr.raw);
  if (bare) return { ok: true, type: refType(bare[1]!, ctx) };
  const cls = classifyLiteralField(expr.raw);
  if (!cls) return { ok: true, type: STRING };
  if (cls.kind === "string") return { ok: true, type: cls.interpolated ? STRING : { kind: "string_lit", value: cls.inner } };
  if (cls.kind === "number") return { ok: true, type: { kind: "scalar", type: "number" as ScalarType } };
  if (cls.kind === "boolean") return { ok: true, type: { kind: "scalar", type: "boolean" as ScalarType } };
  return { ok: true, type: refType(cls.path, ctx) };
}

/** The static type of one non-`fail` match arm body (a call, a name, a field path or a string). */
function armBodyType(arm: MatchArmDef, ctx: LiteralTypeCtx): InferType {
  const body = arm.body;
  if (body.kind === "call") {
    const t = ctx.resolveCallType(body.callee.value);
    return t ? widen(t) : STRING;
  }
  if (body.kind === "var") return refType(body.name, ctx);
  if (body.kind === "literal" && !body.tripleQuoted) {
    const t = inferExprType({ kind: "literal", raw: body.raw }, ctx);
    if (t.ok) return t.type;
  }
  return STRING;
}

/** Source text of a match arm for an error message (`_ => read_cursor()`). */
function armLabel(arm: MatchArmDef): string {
  const pat = (p: MatchPatternDef): string => {
    if (p.kind === "string_literal") return JSON.stringify(p.value);
    if (p.kind === "regex") return `/${p.source}/`;
    if (p.kind === "boolean") return String(p.value);
    if (p.kind === "wildcard") return "_";
    return p.patterns.map(pat).join(" | ");
  };
  const b = arm.body;
  const body = b.kind === "call" ? `${b.callee.value}(${b.args?.length ? "…" : ""})` : b.kind === "var" ? b.name : b.kind === "literal" ? b.raw : "fail";
  return `${pat(arm.pattern)} => ${body}`;
}

/**
 * The static type of a `match` used as a value: the common type of its arms.
 * A `fail` arm does not count. When no arm is a record / array the match is a
 * string (as before). Otherwise the type is the first arm type every other arm
 * is assignable to; when there is none, `mismatch` names the first arm that does
 * not fit the first arm's type, and `type` falls back to that first arm's type
 * (so a single error is reported, by the match validator).
 */
export function matchArmsType(
  m: MatchExprDef,
  ctx: LiteralTypeCtx,
): { type: InferType; mismatch?: { message: string; loc: SourceLoc } } {
  const arms = m.arms.filter((a) => a.body.kind !== "fail").map((arm) => ({ arm, type: armBodyType(arm, ctx) }));
  // Arms that are all strings type the match `string`. A record / array, number,
  // or boolean arm (the runtime keeps those typed) needs a common type.
  const typed = (t: InferType): boolean => t.kind === "record" || t.kind === "array" || (t.kind === "scalar" && t.type !== "string");
  if (!arms.some((a) => typed(a.type))) return { type: STRING };
  for (const cand of arms) {
    const target = toTypeExpr(cand.type);
    if (arms.every((a) => assignable(a.type, target).ok)) return { type: cand.type };
  }
  const first = arms[0]!;
  const firstTarget = toTypeExpr(first.type);
  for (const a of arms.slice(1)) {
    const res = assignable(a.type, firstTarget);
    if (res.ok) continue;
    const loc = a.arm.body.kind === "call" ? a.arm.body.callee.loc : m.loc;
    const message = `match arms have no common type: arm \`${armLabel(a.arm)}\` does not fit the type of arm \`${armLabel(first.arm)}\`: ${res.message}`;
    return { type: first.type, mismatch: { message, loc } };
  }
  return { type: first.type };
}

/**
 * Infer a list comprehension's static type: `[T]`, where `T` is the element
 * expression's type with the loop variable bound to the source's element type.
 */
function inferComprehensionType(expr: Extract<Expr, { kind: "comprehension" }>, ctx: LiteralTypeCtx): InferResult {
  const srcPath = expr.coalesce ? expr.coalesce.source : expr.sourceVar;
  const srcType = refType(srcPath, ctx);
  const elementType = srcType.kind === "array" ? srcType.element : STRING;
  const childCtx: LiteralTypeCtx = {
    ...ctx,
    recordTypes: new Map(ctx.recordTypes).set(expr.iterVar, toTypeExpr(elementType)),
  };
  const et = inferExprType(expr.element, childCtx);
  if (!et.ok) return et;
  return { ok: true, type: { kind: "array", element: et.type } };
}

/** Infer the anonymous type of a record / array literal. */
export function inferLiteralType(expr: Expr, ctx: LiteralTypeCtx): InferResult {
  if (expr.kind === "record_lit") {
    const fields: InferField[] = [];
    for (const f of expr.fields) {
      const ft = inferExprType(f.value, ctx);
      if (!ft.ok) return ft;
      fields.push({ name: f.name, optional: false, type: ft.type });
    }
    return { ok: true, type: { kind: "record", fields } };
  }
  if (expr.kind === "array_lit") {
    if (expr.elements.length === 0) return { ok: true, type: { kind: "empty_array" } };
    const elemTypes: InferType[] = [];
    for (const e of expr.elements) {
      const et = inferExprType(e, ctx);
      if (!et.ok) return et;
      elemTypes.push(et.type);
    }
    let common = elemTypes[0]!;
    for (let i = 1; i < elemTypes.length; i += 1) {
      const u = unify(common, elemTypes[i]!);
      if (!u) {
        return {
          ok: false,
          message: "array elements have no common type; every element must have the same shape",
          loc: expr.loc,
        };
      }
      common = u;
    }
    return { ok: true, type: { kind: "array", element: common } };
  }
  return inferExprType(expr, ctx);
}

/**
 * Check an `Expr` value against an expected concrete type, naming the exact field
 * / element path on a mismatch (`changes[1].note: expected string, got number`).
 * A record / array literal is checked structurally field by field and element by
 * element so the path keeps indices; any other value is inferred and run through
 * the shared {@link assignable} check. The empty-array literal fills any array.
 */
export function checkLiteralAgainst(expr: Expr, target: TypeExpr, ctx: LiteralTypeCtx, path = ""): AssignResult {
  if (target.kind === "optional") return checkLiteralAgainst(expr, target.type, ctx, path);
  if (expr.kind === "record_lit" && target.kind === "record") {
    for (const f of expr.fields) {
      if (!target.fields.some((tf) => tf.name === f.name)) {
        return failPath(path, `unexpected field "${f.name}"`);
      }
    }
    for (const tf of target.fields) {
      const field = expr.fields.find((f) => f.name === tf.name);
      const fp = path ? `${path}.${tf.name}` : tf.name;
      if (!field) {
        if (unwrapOptional(tf.type).optional) continue;
        return failPath(path, `missing required field "${tf.name}"`);
      }
      const r = checkLiteralAgainst(field.value, tf.type, ctx, fp);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  if (expr.kind === "array_lit" && target.kind === "array") {
    for (let i = 0; i < expr.elements.length; i += 1) {
      const r = checkLiteralAgainst(expr.elements[i]!, target.element, ctx, `${path}[${i}]`);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  const inferred = inferExprType(expr, ctx);
  if (!inferred.ok) return { ok: false, message: path ? `${path}: ${inferred.message}` : inferred.message };
  return assignable(inferred.type, target, path);
}

function failPath(path: string, message: string): AssignResult {
  return { ok: false, message: path ? `${path}: ${message}` : message };
}

/** Merge two element types into a common one, or null when there is none. */
function unify(a: InferType, b: InferType): InferType | null {
  if (a.kind === "empty_array") return b.kind === "empty_array" || b.kind === "array" ? b : null;
  if (b.kind === "empty_array") return a.kind === "array" ? a : null;
  const aVals = enumValues(a);
  const bVals = enumValues(b);
  if (aVals && bVals) return { kind: "enum", values: [...new Set([...aVals, ...bVals])] };
  // A string literal / enum combines with scalar `string` into `string`.
  if ((aVals && isStringScalar(b)) || (bVals && isStringScalar(a))) return STRING;
  if (a.kind === "scalar" && b.kind === "scalar" && a.type === b.type) return a;
  if (a.kind === "array" && b.kind === "array") {
    const el = unify(a.element, b.element);
    return el ? { kind: "array", element: el } : null;
  }
  if (a.kind === "record" && b.kind === "record") {
    // Union of field names: a field present in both must unify (optional if
    // optional in either), and a field present in only one is optional.
    const names = [...new Set([...a.fields.map((f) => f.name), ...b.fields.map((f) => f.name)])];
    const fields: InferField[] = [];
    for (const name of names) {
      const af = a.fields.find((f) => f.name === name);
      const bf = b.fields.find((f) => f.name === name);
      if (af && bf) {
        const t = unify(af.type, bf.type);
        if (!t) return null;
        fields.push({ name, optional: af.optional || bf.optional, type: t });
      } else {
        const only = (af ?? bf)!;
        fields.push({ name, optional: true, type: only.type });
      }
    }
    return { kind: "record", fields };
  }
  return null;
}

function enumValues(t: InferType): string[] | null {
  if (t.kind === "string_lit") return [t.value];
  if (t.kind === "enum") return t.values;
  return null;
}

function isStringScalar(t: InferType): boolean {
  return t.kind === "scalar" && t.type === "string";
}

/**
 * Convert an inferred type into a concrete {@link TypeExpr} to store as a
 * binding's static type: a string literal becomes a one-value enum, and an empty
 * array becomes `[string]` as a best effort (it stays assignable to any array
 * where it is directly checked). Used only for the binding map; the exact type,
 * with `empty_array` preserved, drives the assignability check at its use site.
 */
export function toTypeExpr(t: InferType): TypeExpr {
  if (t.kind === "scalar") return { kind: "scalar", type: t.type };
  if (t.kind === "string_lit") return { kind: "enum", values: [t.value] };
  if (t.kind === "enum") return { kind: "enum", values: t.values };
  if (t.kind === "array") return { kind: "array", element: toTypeExpr(t.element) };
  if (t.kind === "empty_array") return { kind: "array", element: { kind: "scalar", type: "string" } };
  return {
    kind: "record",
    fields: t.fields.map((f) => {
      const type = toTypeExpr(f.type);
      return { name: f.name, type: f.optional ? { kind: "optional", type } : type };
    }),
  };
}
