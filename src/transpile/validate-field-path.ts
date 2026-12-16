import { MODULE_FIELDS } from "../parser";
import { FIELD_PATH_SRC, parseFieldPath, type PathHop } from "../field-path";
import { unwrapOptional, type TypeExpr } from "../prompt-schema";
import type { CondOperand, CondOperator } from "../types";
import type { ValidatorCtx } from "./validate-step-ctx";
import { pathRoot, splitHopType } from "./validate-split-hop";

/** The numeric ordering operators; both operands must be `number`. */
const ORDERING: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);

/** A human label for a scalar / enum leaf type, for the "is a string; … compares numbers" errors. */
export function leafLabel(type: TypeExpr): string {
  return type.kind === "scalar" ? type.type : "string";
}

/** True when a leaf / source type is definitely the scalar `number`. */
export function isNumberType(type: TypeExpr | undefined): boolean {
  return type?.kind === "scalar" && type.type === "number";
}

/** True when a leaf / source / element type is the scalar `boolean`. */
export function isBooleanType(type: TypeExpr | undefined): boolean {
  return type?.kind === "scalar" && type.type === "boolean";
}

/** The rejection for a string literal compared with / matched against a `boolean` subject. */
function booleanStringMessage(name: string): string {
  return `"${name}" is a boolean; compare it with true or false, not a string: ${name} == true`;
}

// Static checking of deep record field access (`r.a.b.c`), array indexing
// (`xs[i]`) and length (`xs.length`), and `if` / `match` subjects. One
// `walkFieldPath` resolves a hop list against a record/array type, producing the
// exact diagnostic for an unknown segment, indexing a non-array, a non-number
// index, `.length` on a non-array, or reach-through of an optional record / array
// field. The ctx-aware wrappers (`validateFieldAccess`, `resolveSubjectLeaf`) add
// the enum-literal and whole-record-subject checks each position needs.

const NUMBER: TypeExpr = { kind: "scalar", type: "number" };
const STRING: TypeExpr = { kind: "scalar", type: "string" };

/**
 * The type at the end of a resolved field path. `leafOptional` is the last hop's
 * own optionality; `optional` is the whole path's optionality — true when **any**
 * hop is optional (optional values map semantics: `r.user.name` is `string?`
 * when `user` or `name` is optional, absent when any segment along the way is).
 * An `[index]` hop is always optional (out-of-range / negative / non-integer is
 * absent, never a failure); `.length` is `number`, definite unless the array was
 * reached through an optional segment.
 */
export type WalkResult =
  | { ok: true; leaf: TypeExpr; leafName: string; leafOptional: boolean; optional: boolean }
  | { ok: false; message: string };

/** True when a name is statically known to be `number`-typed (a valid index name). */
export type NumberNameCheck = (name: string) => boolean;

/**
 * Walk `hops` from the record/array `root` bound to `baseName`, checking each hop
 * statically. The returned `leaf` is the type reached after the last hop;
 * `leafName` names the last field (or `baseName` with no hops). Reaching **through**
 * an optional record / array (a `?` field or an `[index]`) is allowed (map
 * semantics) and marks the whole path optional; a later use needs `??`.
 * `isNumberName`, when given, validates a name used as an `[index]`.
 */
export function walkFieldPath(
  root: TypeExpr,
  hops: PathHop[],
  baseName: string,
  isNumberName?: NumberNameCheck,
): WalkResult {
  let cur = root;
  let curName = baseName;
  let curPath = baseName;
  let curOptional = false;
  let anyOptional = false;
  for (const hop of hops) {
    if (hop.kind === "index") {
      if (cur.kind !== "array") {
        return { ok: false, message: `"${curName}" is not an array; it cannot be indexed` };
      }
      const digits = /^[0-9]+$/.test(hop.raw);
      if (!digits && isNumberName && !isNumberName(hop.raw)) {
        // `hop.raw` is a name here (a non-digit index is grammar-restricted to an
        // identifier); an untyped const needs a `number` annotation to index.
        return {
          ok: false,
          message: `index "${hop.raw}" must be a non-negative integer or a number; declare it const ${hop.raw}: number = 1`,
        };
      }
      cur = cur.element;
      curName = `${curName}[${hop.raw}]`;
      curPath = `${curPath}[${hop.raw}]`;
      curOptional = true;
      anyOptional = true; // indexing is always optional (out of range → absent).
      continue;
    }
    if (hop.kind === "lines" || hop.kind === "split") {
      // `.lines()` / `.split(sep)` split a string into a definite `[string]`; a
      // reach-through optional keeps the whole path optional (`string?` → `[string]?`).
      const split = splitHopType(cur, hop, curName);
      if (!split.ok) return split;
      [cur, curName, curPath, curOptional] = [split.type, curName + split.label, curPath + split.label, false];
      continue;
    }
    if (hop.kind === "join") {
      // `.join(sep)` is array-only and yields a definite `string`; a reach-through
      // optional array keeps the whole path optional (`anyOptional`), so an optional
      // `[string]?` maps to `string?`.
      if (cur.kind !== "array") {
        return { ok: false, message: `.join is only valid on arrays; "${curName}" is not an array` };
      }
      const el = cur.element;
      if (el.kind !== "scalar" && el.kind !== "enum") {
        return {
          ok: false,
          message: `join needs scalar elements; map them first, for example [x.name for x in xs].join(", ")`,
        };
      }
      cur = STRING;
      curName = `${curName}.join(...)`;
      curPath = `${curPath}.join(...)`;
      curOptional = false;
      continue;
    }
    // A `.field` hop. On an array, only `.length` (its element count) is valid.
    if (cur.kind === "array") {
      if (hop.name === "length") {
        cur = NUMBER;
        curName = `${curName}.length`;
        curPath = `${curPath}.length`;
        curOptional = false; // length itself is definite; `anyOptional` carries reach-through.
        continue;
      }
      return { ok: false, message: `"${curName}" is an array; use [index] or .length, not ".${hop.name}"` };
    }
    if (cur.kind !== "record") {
      if (hop.name === "length") {
        return { ok: false, message: `.length is only valid on arrays; "${curName}" is not an array` };
      }
      return { ok: false, message: `"${curName}" is not a record; it has no field "${hop.name}"` };
    }
    const field = cur.fields.find((f) => f.name === hop.name);
    if (!field) {
      const names = cur.fields.map((f) => f.name).join(", ");
      const typeLabel = cur.name ?? "the record type";
      return {
        ok: false,
        message: `field "${hop.name}" is not defined on ${typeLabel} for "${curPath}"; available fields: ${names}`,
      };
    }
    const slot = unwrapOptional(field.type);
    if (slot.optional) anyOptional = true;
    cur = slot.type;
    curName = hop.name;
    curPath = `${curPath}.${hop.name}`;
    curOptional = slot.optional;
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
  /** Names statically known to be `number`-typed, so they may be used as an `[index]`. */
  numberVars?: Set<string>;
  /** Names in scope; when given, a `.lines()` / `.split` base must be one of them (or a catch binding). */
  knownVars?: Set<string>;
  recoverBindings?: Set<string>;
}

/** A `number`-name check bound to a {@link SourceCtx} (absent → index names are not validated). */
function numberNameCheck(ctx: SourceCtx): NumberNameCheck | undefined {
  const nums = ctx.numberVars;
  if (!nums) return undefined;
  return (name: string) => nums.has(name);
}

export function resolveSourceInfo(source: string, ctx: SourceCtx): SourceInfo {
  const { base, hops } = parseFieldPath(source);
  const isNum = numberNameCheck(ctx);
  if (base === "module") return { kind: "plain" };
  const optRoot = ctx.optionalTypes?.get(base);
  if (optRoot !== undefined) {
    if (hops.length === 0) return { kind: "typed", type: optRoot, optional: true };
    const res = walkFieldPath(optRoot, hops, base, isNum);
    if (!res.ok) return { kind: "error", message: res.message };
    return { kind: "typed", type: res.leaf, optional: true };
  }
  const root = pathRoot(base, hops, ctx);
  if (root === undefined) return { kind: "plain" };
  if ("error" in root) return { kind: "error", message: root.error };
  if (hops.length === 0) return { kind: "typed", type: root, optional: false };
  const res = walkFieldPath(root, hops, base, isNum);
  if (!res.ok) return { kind: "error", message: res.message };
  return { kind: "typed", type: res.leaf, optional: res.optional };
}

/** Top-level field names of a static type, for the legacy `${capture_field}` check. */
export function topFieldNames(type: TypeExpr): string[] {
  return type.kind === "record" ? type.fields.map((f) => f.name) : [];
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
 * The error for an optional `number` operand on the right of `<` / `<=` / `>` /
 * `>=`: `??` is not part of the operand grammar, so the hint swaps the sides
 * (mirroring the operator) to put the optional value on the left, where `??` is allowed.
 */
export function optionalOperandMessage(path: string, operator: CondOperator): string {
  const mirrored = operator === "<" ? ">" : operator === "<=" ? ">=" : operator === ">" ? "<" : operator === ">=" ? "<=" : operator;
  return `"${path}" is optional, and ?? is not allowed on the right of ${operator}; swap the sides: ${path} ?? <default> ${mirrored} …`;
}

/**
 * Validate a field / index / length reference `path` (`r.a.b`, `xs[0]`,
 * `xs.length`, `r.rows[0].cells[2]`). `module` is the builtin record (scalar
 * fields only). A non-record base is "not a typed prompt capture". In a `use`
 * context, a bare optional leaf (any optional field, or any `[index]` hop) is an
 * error; in a `slot` context it is accepted as-is.
 */
export function validateFieldAccess(
  path: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
  context: FieldContext,
): void {
  const { base, hops } = parseFieldPath(path);
  if (base === "module") {
    const field = hops[0]?.kind === "field" ? hops[0].name : undefined;
    const err = (message: string): void =>
      ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
    if (field === undefined || !MODULE_FIELDS.includes(field)) {
      err(`module has no field "${field ?? ""}"; valid fields: ${MODULE_FIELDS.join(", ")}`);
      return;
    }
    if (hops.length > 1) {
      const next = hops[1]?.kind === "field" ? hops[1].name : "";
      err(`"module.${field}" is a string; it has no field "${next}"`);
    }
    return;
  }
  const prefix = `\${${path}}: `;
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

/** Resolve a `IDENT.…` / indexed reference string, validating it in `context`. */
export function validateDottedRef(
  ref: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
  context: FieldContext,
): void {
  validateFieldAccess(ref, loc, ctx, context);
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
  const { base, hops } = parseFieldPath(subject);
  if (base === "module") {
    validateFieldAccess(subject, loc, ctx, "use");
    return { kind: "plain" };
  }
  const prefix = `\${${subject}}: `;
  const err = (message: string): void =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", prefix + message);
  const root = pathRoot(base, hops, ctx);
  if (root === undefined) return { kind: "plain" };
  if ("error" in root) {
    err(root.error);
    return { kind: "error" };
  }
  if (hops.length === 0) return { kind: "leaf", type: root, name: base };
  const res = walkFieldPath(root, hops, base, numberNameCheck(ctx));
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
 * subject must be narrowed to a field; a numeric comparison needs a `number`
 * subject (and a string literal against a number subject is rejected); a
 * `true` / `false` operand or arm needs a `boolean` subject, and a `boolean`
 * subject rejects string literals; an enum field's `==` / `!=` literal, and every
 * `match` string arm, must be one of the enum's values. Regex comparisons and
 * regex arms are not checked.
 */
export function checkSubjectLeaf(
  leaf: Extract<SubjectLeaf, { kind: "leaf" }>,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
  probe:
    | { kind: "if"; operator: CondOperator; operand: CondOperand }
    | { kind: "match"; literals: string[]; hasBoolean: boolean },
): void {
  const err = (message: string): void =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
  if (leaf.type.kind === "record" || leaf.type.kind === "array") {
    err(`compare a field of "${leaf.name}", not the whole record`);
    return;
  }
  const subjIsBoolean = isBooleanType(leaf.type);
  if (probe.kind === "match") {
    if (subjIsBoolean) {
      if (probe.literals.length > 0) err(booleanStringMessage(leaf.name));
      return;
    }
    if (probe.hasBoolean) err(`"${leaf.name}" is a ${leafLabel(leaf.type)}; true / false arms match a boolean`);
    if (leaf.type.kind !== "enum") return;
    for (const lit of probe.literals) {
      if (!leaf.type.values.includes(lit)) {
        err(`enum field "${leaf.name}" allows ${enumAllowed(leaf.type.values)}; got "${lit}"`);
      }
    }
    return;
  }
  const { operator, operand } = probe;
  const subjIsNumber = isNumberType(leaf.type);
  const operandIsNumber = operand.kind === "number" || operand.kind === "number_ref" || operand.kind === "number_call";
  if (operand.kind === "boolean") {
    if (!subjIsBoolean) err(`"${leaf.name}" is a ${leafLabel(leaf.type)}; ${operator} ${operand.value} compares booleans`);
    return;
  }
  if (ORDERING.has(operator)) {
    if (!subjIsNumber) err(`"${leaf.name}" is a ${leafLabel(leaf.type)}; ${operator} compares numbers`);
    return;
  }
  if (operandIsNumber) {
    if (!subjIsNumber) err(`"${leaf.name}" is a ${leafLabel(leaf.type)}; ${operator} with a number compares numbers`);
    return;
  }
  if (operand.kind === "string_literal") {
    if (subjIsNumber) {
      err(`"${leaf.name}" is a number; compare it with a number, not a string`);
      return;
    }
    if (subjIsBoolean) {
      err(booleanStringMessage(leaf.name));
      return;
    }
    if (leaf.type.kind === "enum" && !leaf.type.values.includes(operand.value)) {
      err(`enum field "${leaf.name}" allows ${enumAllowed(leaf.type.values)}; got "${operand.value}"`);
    }
  }
}

/**
 * Type checks for a bare (non-record) `if` / filter subject, which is always a
 * string unless it is a known `number` binding. A string subject in a numeric
 * comparison, a number subject compared with a string, or either compared with
 * `true` / `false`, is `E_VALIDATE`.
 */
export function checkPlainSubjectNumeric(
  subject: string,
  operator: CondOperator,
  operand: CondOperand,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  const err = (message: string): void =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
  const subjIsNumber = !subject.includes(".") && !subject.includes("[") && (ctx.numberVars?.has(subject) ?? false);
  const operandIsNumber = operand.kind === "number" || operand.kind === "number_ref" || operand.kind === "number_call";
  if (operand.kind === "boolean") {
    err(`"${subject}" is a ${subjIsNumber ? "number" : "string"}; ${operator} ${operand.value} compares booleans`);
    return;
  }
  if (subjIsNumber) {
    if ((operator === "==" || operator === "!=") && operand.kind === "string_literal") {
      err(`"${subject}" is a number; compare it with a number, not a string`);
    }
    return;
  }
  if (ORDERING.has(operator)) {
    err(`"${subject}" is a string; ${operator} compares numbers`);
  } else if (operandIsNumber) {
    err(`"${subject}" is a string; ${operator} with a number compares numbers`);
  }
}

/**
 * Validate a `number_ref` operand (a bare name / field path on the right of a
 * comparison): it must resolve to a definite `number`. An unknown path, an
 * optional one (needs `??`), or a non-number type is `E_VALIDATE`. Literals /
 * strings / regexes carry their own type and need no check here.
 */
export function checkCondOperandRef(
  operand: CondOperand,
  operator: CondOperator,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  if (operand.kind !== "number_ref") return;
  const path = operand.path;
  const err = (message: string): void =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
  if (!path.includes(".") && !path.includes("[") && (ctx.numberVars?.has(path) ?? false)) return;
  const info = resolveSourceInfo(path, ctx);
  if (info.kind === "error") {
    err(info.message);
    return;
  }
  if (info.kind === "typed" && info.optional) {
    err(optionalOperandMessage(path, operator));
    return;
  }
  if (info.kind === "plain" || !isNumberType(info.type)) {
    const label = info.kind === "plain" ? "string" : leafLabel(info.type);
    err(`"${path}" is a ${label}; ${operator} compares numbers`);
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
  const { base, hops } = parseFieldPath(wholePath);
  const root = recordTypes.get(base);
  if (!root) return undefined;
  if (hops.length === 0) return root;
  const res = walkFieldPath(root, hops, base);
  // An optional path (any optional hop, incl. an `[index]`) binds into
  // `optionalTypes`, not here.
  if (!res.ok || res.optional) return undefined;
  return res.leaf.kind === "record" || res.leaf.kind === "array" ? res.leaf : undefined;
}

/**
 * Resolve a `for … in <source>` source to how the loop iterates it. `for`
 * iterates typed arrays only: a record / array binding or a dotted field
 * reference whose static type is `[T]` (including `s.lines()` / `s.split(sep)`)
 * yields its element type (bound per iteration). Every other source is rejected —
 * a string (a string is always a string: `for` does not split it; `.lines()`
 * does), a record, or an optional array field.
 */
export type ForSource =
  | { kind: "array"; element: TypeExpr }
  | { kind: "error"; message: string };

export function resolveForSource(
  source: string,
  ctx: SourceCtx,
  knownVars: Set<string>,
): ForSource {
  const { base, hops } = parseFieldPath(source);
  const lastHop = hops[hops.length - 1];
  const leafName = lastHop?.kind === "field" ? lastHop.name : base;
  const info = resolveSourceInfo(source, { ...ctx, knownVars: ctx.knownVars ?? knownVars });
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
      message: `for iterates arrays only; "${base}" is a string. Loop over its lines with for x in ${base}.lines(), or have the producing script or prompt declare returns { items: [string] } and iterate that`,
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

/** The record / indexed path of a const RHS that is exactly one whole-string interpolation `"${path}"`. */
const WHOLE_INTERP_RE = new RegExp(`^"\\$\\{(${FIELD_PATH_SRC})\\}"$`);
export function wholeInterpolationPath(raw: string): string | undefined {
  return WHOLE_INTERP_RE.exec(raw)?.[1];
}
