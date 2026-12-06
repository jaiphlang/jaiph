import { MODULE_FIELDS } from "../parser";
import type { TypeExpr } from "../prompt-schema";
import type { ValidatorCtx } from "./validate-step-ctx";

// Static checking of deep record field access (`r.a.b.c`) and `if` / `match`
// subjects. One `walkFieldPath` resolves a dotted path against a record type,
// producing the exact diagnostic for an unknown segment, access through an
// array, or reach-through of an optional record / array field. The ctx-aware
// wrappers (`validateFieldAccess`, `resolveSubjectLeaf`) add the enum-literal and
// whole-record-subject checks each position needs.

/**
 * The type at the end of a resolved field path. `leafOptional` is the last field's
 * own optionality; `optional` is the whole path's optionality — true when **any**
 * segment is optional (optional values map semantics: `r.user.name` is `string?`
 * when `user` or `name` is optional, absent when any segment along the way is).
 */
export type WalkResult =
  | { ok: true; leaf: TypeExpr; leafName: string; leafOptional: boolean; optional: boolean }
  | { ok: false; message: string };

/**
 * Walk `segments` from the record/array `root` bound to `baseName`, checking each
 * segment statically. The returned `leaf` is the type reached after the last
 * segment; `leafName` names the last field (or `baseName` with no segments).
 * Reaching **through** an optional record is allowed (map semantics) and marks the
 * whole path optional; a later use needs `??`.
 */
export function walkFieldPath(root: TypeExpr, segments: string[], baseName: string): WalkResult {
  let cur = root;
  let curName = baseName;
  let curPath = baseName;
  let curOptional = false;
  let anyOptional = false;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (cur.kind === "array") {
      return { ok: false, message: `"${curName}" is an array; index access is not supported` };
    }
    if (cur.kind !== "record") {
      return { ok: false, message: `"${curName}" is not a record; it has no field "${seg}"` };
    }
    const field = cur.fields.find((f) => f.name === seg);
    if (!field) {
      const names = cur.fields.map((f) => f.name).join(", ");
      const typeLabel = cur.name ?? "the record type";
      return {
        ok: false,
        message: `field "${seg}" is not defined on ${typeLabel} for "${curPath}"; available fields: ${names}`,
      };
    }
    if (field.optional) anyOptional = true;
    cur = field.type;
    curName = seg;
    curPath = `${curPath}.${seg}`;
    curOptional = field.optional;
  }
  return { ok: true, leaf: cur, leafName: curName, leafOptional: curOptional, optional: anyOptional };
}

/**
 * Classify an optional source (a bare name or dotted path) for the optional-value
 * rules: its definite type and whether it is optional (`T?`). `plain` is a
 * non-record, non-optional binding (a string); `error` carries the walk message.
 * Resolves a base in `optionalTypes` (an optional binding — any reach-through
 * stays optional) or `recordTypes` (a definite record — optional iff a segment is).
 */
export type SourceInfo =
  | { kind: "error"; message: string }
  | { kind: "plain" }
  | { kind: "typed"; type: TypeExpr; optional: boolean };

/** The maps {@link resolveSourceInfo} reads (a structural subset of `ValidatorCtx`). */
export interface SourceCtx {
  recordTypes: Map<string, TypeExpr>;
  optionalTypes?: Map<string, TypeExpr>;
}

export function resolveSourceInfo(source: string, ctx: SourceCtx): SourceInfo {
  const { base, segments } = splitPath(source);
  if (base === "module") return { kind: "plain" };
  const optRoot = ctx.optionalTypes?.get(base);
  if (optRoot !== undefined) {
    if (segments.length === 0) return { kind: "typed", type: optRoot, optional: true };
    const res = walkFieldPath(optRoot, segments, base);
    if (!res.ok) return { kind: "error", message: res.message };
    return { kind: "typed", type: res.leaf, optional: true };
  }
  const root = ctx.recordTypes.get(base);
  if (root === undefined) {
    if (segments.length > 0) {
      return {
        kind: "error",
        message: `"${base}" is not a typed prompt capture; dot notation requires a prompt with "returns" schema`,
      };
    }
    return { kind: "plain" };
  }
  if (segments.length === 0) return { kind: "typed", type: root, optional: false };
  const res = walkFieldPath(root, segments, base);
  if (!res.ok) return { kind: "error", message: res.message };
  return { kind: "typed", type: res.leaf, optional: res.optional };
}

/** Top-level field names of a static type, for the legacy `${capture_field}` check. */
export function topFieldNames(type: TypeExpr): string[] {
  return type.kind === "record" ? type.fields.map((f) => f.name) : [];
}

function splitPath(path: string): { base: string; segments: string[] } {
  const parts = path.split(".");
  return { base: parts[0]!, segments: parts.slice(1) };
}

/**
 * Where a field reference appears (optional values):
 * - `slot`: a `const` initialiser or an optional record-literal field — an
 *   optional value is accepted as it is (absence carries through).
 * - `use`: every other position (`${…}`, call args, `if` / `match` / `for`
 *   subjects, `send`, required fields, `return` in a non-optional def). A bare
 *   optional value here is `E_VALIDATE`; it must be written `<expr> ?? <default>`.
 */
export type FieldContext = "slot" | "use";

/** The rule-3 error for a bare optional value used without `??`. */
export function optionalUseMessage(path: string): string {
  return `"${path}" is optional; write ${path} ?? <default>`;
}

/**
 * Validate a deep field reference `varName`.`segments`. `module` is the builtin
 * record (scalar fields only). A non-record base is "not a typed prompt capture".
 * In a `value` context, binding or passing an optional record / array leaf is an
 * error; in a `string` context it reads as text.
 */
/** The `${a.b.c}: ` prefix the field-access diagnostics carry (names the whole reference). */
function refPrefix(varName: string, segments: string[]): string {
  return `\${${[varName, ...segments].join(".")}}: `;
}

export function validateFieldAccess(
  varName: string,
  segments: string[],
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
  context: FieldContext,
): void {
  if (varName === "module") {
    const field = segments[0];
    const err = (message: string): void =>
      ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
    if (field === undefined || !MODULE_FIELDS.includes(field)) {
      err(`module has no field "${field ?? ""}"; valid fields: ${MODULE_FIELDS.join(", ")}`);
      return;
    }
    if (segments.length > 1) {
      err(`"module.${field}" is a string; it has no field "${segments[1]}"`);
    }
    return;
  }
  const prefix = refPrefix(varName, segments);
  const path = [varName, ...segments].join(".");
  const info = resolveSourceInfo(path, ctx);
  if (info.kind === "error") {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", prefix + info.message);
    return;
  }
  // A bare optional value used outside a slot needs `??` (rule 3, optional values).
  if (info.kind === "typed" && info.optional && context === "use") {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", optionalUseMessage(path));
  }
}

/** Resolve a dotted `IDENT.…` reference string, validating it in `context`. */
export function validateDottedRef(
  ref: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
  context: FieldContext,
): void {
  const { base, segments } = splitPath(ref);
  validateFieldAccess(base, segments, loc, ctx, context);
}

/** An `if` / `match` subject resolved against the record-type map. */
export type SubjectLeaf =
  | { kind: "plain" } // not a record binding and unchecked (today's behaviour)
  | { kind: "error" } // a diagnostic was already emitted
  | { kind: "leaf"; type: TypeExpr; name: string };

/**
 * Resolve the static type an `if` / `match` subject reads. A whole record / array
 * binding and a dotted access both resolve to a `leaf`; the caller applies the
 * enum-literal and whole-record checks. A plain non-record identifier is `plain`.
 */
export function resolveSubjectLeaf(
  subject: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): SubjectLeaf {
  const { base, segments } = splitPath(subject);
  if (base === "module") {
    validateFieldAccess(base, segments, loc, ctx, "use");
    return { kind: "plain" };
  }
  const prefix = refPrefix(base, segments);
  const err = (message: string): void =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", prefix + message);
  const root = ctx.recordTypes.get(base);
  if (!root) {
    if (segments.length === 0) return { kind: "plain" };
    err(`"${base}" is not a typed prompt capture; dot notation requires a prompt with "returns" schema`);
    return { kind: "error" };
  }
  if (segments.length === 0) return { kind: "leaf", type: root, name: base };
  const res = walkFieldPath(root, segments, base);
  if (!res.ok) {
    err(res.message);
    return { kind: "error" };
  }
  return { kind: "leaf", type: res.leaf, name: subject };
}

function enumAllowed(values: string[]): string {
  return values.map((v) => `"${v}"`).join(" | ");
}

/**
 * Apply the subject-type checks for an `if` or a `match`: a whole record / array
 * subject must be narrowed to a field; an enum field's `==` / `!=` literal, and
 * every `match` string arm, must be one of the enum's values. Regex comparisons
 * and regex arms are not checked.
 */
export function checkSubjectLeaf(
  leaf: Extract<SubjectLeaf, { kind: "leaf" }>,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
  probe:
    | { kind: "if"; operator: string; operand: { kind: "string_literal"; value: string } | { kind: "regex"; source: string } }
    | { kind: "match"; literals: string[] },
): void {
  const err = (message: string): void =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
  if (leaf.type.kind === "record" || leaf.type.kind === "array") {
    err(`compare a field of "${leaf.name}", not the whole record`);
    return;
  }
  if (leaf.type.kind !== "enum") return;
  const values = leaf.type.values;
  if (probe.kind === "if") {
    if ((probe.operator === "==" || probe.operator === "!=") && probe.operand.kind === "string_literal") {
      if (!values.includes(probe.operand.value)) {
        err(`enum field "${leaf.name}" allows ${enumAllowed(values)}; got "${probe.operand.value}"`);
      }
    }
    return;
  }
  for (const lit of probe.literals) {
    if (!values.includes(lit)) {
      err(`enum field "${leaf.name}" allows ${enumAllowed(values)}; got "${lit}"`);
    }
  }
}

/**
 * The record / array type a `const` binding inherits, or `undefined` for a string
 * binding. `const r2 = r` and `const f = r.meta` (a required record / array field)
 * carry the type; a scalar / enum leaf, an optional record / array leaf, or a
 * non-record source do not.
 */
export function constRecordType(
  recordTypes: Map<string, TypeExpr>,
  wholePath: string | undefined,
): TypeExpr | undefined {
  if (wholePath === undefined) return undefined;
  const { base, segments } = splitPath(wholePath);
  const root = recordTypes.get(base);
  if (!root) return undefined;
  if (segments.length === 0) return root;
  const res = walkFieldPath(root, segments, base);
  // An optional path (any segment optional) binds into `optionalTypes`, not here.
  if (!res.ok || res.optional) return undefined;
  return res.leaf.kind === "record" || res.leaf.kind === "array" ? res.leaf : undefined;
}

/**
 * Resolve a `for … in <source>` source to how the loop iterates it. `for`
 * iterates typed arrays only: a record / array binding or a dotted field
 * reference whose static type is `[T]` yields its element type (bound per
 * iteration). Every other source is rejected — a string (a string is always a
 * string: there is no line iteration), a record, or an optional array field.
 */
export type ForSource =
  | { kind: "array"; element: TypeExpr }
  | { kind: "error"; message: string };

/** The hint appended to the "for iterates arrays only" rejection for a string source. */
const FOR_STRING_HINT =
  "Have the producing script or prompt declare returns { items: [string] } and iterate that";

export function resolveForSource(
  source: string,
  ctx: SourceCtx,
  knownVars: Set<string>,
): ForSource {
  const { base, segments } = splitPath(source);
  const leafName = segments.length > 0 ? segments[segments.length - 1]! : base;
  const info = resolveSourceInfo(source, ctx);
  if (info.kind === "error") return { kind: "error", message: info.message };
  if (info.kind === "plain") {
    if (!knownVars.has(base)) {
      return { kind: "error", message: `for ... in <name>: "${base}" is not a known variable in this scope` };
    }
    // A known, non-record binding (untyped param / call capture, const string,
    // `${…}` string, module-level const) is always a string. `for` no longer
    // splits text into lines.
    return {
      kind: "error",
      message: `for iterates arrays only; "${base}" is a string. ${FOR_STRING_HINT}`,
    };
  }
  // An optional array source without a `?? default` needs one (optional values).
  if (info.optional) {
    return { kind: "error", message: optionalUseMessage(source) };
  }
  if (info.type.kind === "array") {
    return { kind: "array", element: info.type.element };
  }
  if (info.type.kind === "record") {
    return { kind: "error", message: `"${leafName}" is a record; iterate one of its array fields` };
  }
  return { kind: "error", message: `"${leafName}" is not an array; iterate an array field` };
}

/** The record path of a const RHS that is exactly one whole-string interpolation `"${path}"`. */
const WHOLE_INTERP_RE = /^"\$\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\}"$/;
export function wholeInterpolationPath(raw: string): string | undefined {
  return WHOLE_INTERP_RE.exec(raw)?.[1];
}
