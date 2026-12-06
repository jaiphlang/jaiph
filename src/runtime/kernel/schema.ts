// Runtime checker for typed prompts (returns '{ field: type }').
//
// The type grammar and its parser live in the shared leaf `src/prompt-schema.ts`
// (also used by the compiler). This file owns the runtime-only concerns:
// extracting a JSON object from the agent's raw text (`extractJson`), checking
// and canonicalising it against a type (`checkValue` / `canonicalJson`), and
// describing the shape to the agent (`describeSchema`).

import { parseReturnsSchema, type TypeExpr, type TypeField, type SchemaField } from "../../prompt-schema";
import type { Def, TypeRef } from "../../types";
import { buildTypeWorld, expandErrorMessage, expandType, resolveReturnsRef, type TypeWorld } from "../../type-world";

export { buildTypeWorld, type TypeWorld };

/**
 * Resolve a prompt's `returns` to the schema fields the backend output is
 * checked against: parse a `"{ … }"` schema string, or expand a `returns
 * <TypeName>` reference against `modulePath`'s types in `world`. The compiler
 * already validated both, so a failure here is defensive.
 */
export function resolveReturnsSchema(
  returns: string | undefined,
  returnsRef: TypeRef | undefined,
  modulePath: string,
  world: TypeWorld,
): { ok: true; fields?: SchemaField[] } | { ok: false; error: string } {
  if (returns !== undefined) {
    const parsed = parseReturnsSchema(returns);
    return parsed.ok ? { ok: true, fields: parsed.fields } : { ok: false, error: parsed.message };
  }
  if (returnsRef !== undefined) {
    const res = resolveReturnsRef(returnsRef, modulePath, world);
    if (!res.ok) return { ok: false, error: expandErrorMessage(res.error, returnsRef.name) };
    if (res.type.kind !== "record") return { ok: false, error: `returns type "${returnsRef.name}" is not a record` };
    return { ok: true, fields: res.type.fields };
  }
  return { ok: true, fields: undefined };
}

/** A checked, canonical value: a scalar, an array, or a record. */
export type RecordValue =
  | string
  | number
  | boolean
  | RecordValue[]
  | { [key: string]: RecordValue };

/** Own-property check that never walks the prototype chain (`"toString" in obj`
 *  would follow it and read an inherited member as if the field were present). */
function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Assign `value` as an own data property, bypassing any setter. A field named
 * `__proto__` assigned with `out[name] = …` would run the prototype setter and
 * swap the object's prototype; `defineProperty` cannot. The compiler rejects
 * reserved field names, but a `--raw` run reloads without validation, so the
 * runtime stays defensive here.
 */
function setField(out: { [key: string]: RecordValue }, name: string, value: RecordValue): void {
  Object.defineProperty(out, name, { value, writable: true, enumerable: true, configurable: true });
}

/** True when `s` is well-formed UTF-16 (no unpaired surrogate). Uses the ES2024
 *  `String.prototype.isWellFormed` (present on Node ≥ 20) through a cast, since the
 *  project's TS lib target predates it. */
function isWellFormedString(s: string): boolean {
  return (s as unknown as { isWellFormed(): boolean }).isWellFormed();
}

// `extractJson` (prompt-only recovery of a `{ … }` object from raw text, which
// may wrap it in prose or a fenced block) lives in the sibling
// `schema-extract.ts`; re-exported so callers keep one import site.
export { extractJson } from "./schema-extract";

/**
 * A message if `s` is not a safe string value: a NUL byte would make Node reject
 * it later as a subprocess argument ("must be a string without null bytes"), and
 * an unpaired surrogate silently turns into U+FFFD when written as UTF-8. Keys
 * are not checked (unknown keys are dropped anyway). `null` when the string is ok.
 */
function stringContentError(s: string, lead: string, where: string): string | null {
  if (s.includes("\u0000")) return `${lead}${where} contains a NUL character`;
  if (!isWellFormedString(s)) return `${lead}${where} contains an unpaired surrogate`;
  return null;
}

/** Name a JSON value's type the way the agent sees it (array/null distinguished). */
function typeName(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (v === null) return "null";
  return typeof v;
}

type CheckResult = { ok: true; value: RecordValue } | { ok: false; message: string };

/**
 * How a mismatch names the offending location. A prompt's output reads as
 * `prompt response field "path" …`; a script's output (checked strictly, no
 * extraction) names the bare JSON path so the caller can prefix it with the
 * declaration (`script "load" returns Config: changes[2].path expected …`).
 */
export type CheckStyle = "prompt" | "script";

/** The "where" phrase for a path under `style` (`field "a.b"` / `root`, or bare `a.b`). */
function whereAt(style: CheckStyle, path: string): string {
  if (style === "script") return path || "root";
  return path ? `field "${path}"` : "root";
}

/**
 * Check `v` against `type` at JSON path `path` ("" at the root), producing a
 * canonical `RecordValue` on success or one message naming the offending path,
 * the value, and (for enums) the allowed literals. Records and arrays recurse to
 * any depth; the path extends with `.field` and `[i]` (`changes[2].owner.name`).
 * `style` selects the wording (prompt vs script); the path logic is identical.
 */
function checkAt(path: string, v: unknown, type: TypeExpr, style: CheckStyle): CheckResult {
  const lead = style === "script" ? "" : "prompt response ";
  const where = whereAt(style, path);
  if (type.kind === "scalar") {
    if (typeof v !== type.type) {
      return { ok: false, message: `${lead}${where} expected ${type.type}, got ${typeName(v)}` };
    }
    if (type.type === "number") {
      // `1e400` parses to `Infinity` (would emit `null` in canonical JSON); a
      // 17+ digit integer silently loses precision past 2^53-1 (corrupts IDs).
      if (!Number.isFinite(v)) return { ok: false, message: `${lead}${where} expected a finite number` };
      if (Number.isInteger(v as number) && !Number.isSafeInteger(v as number)) {
        return {
          ok: false,
          message: `${lead}${where} number ${String(v)} is outside the safe integer range; declare the field as string`,
        };
      }
    } else if (type.type === "string") {
      const strErr = stringContentError(v as string, lead, where);
      if (strErr) return { ok: false, message: strErr };
    }
    return { ok: true, value: v as RecordValue };
  }
  if (type.kind === "enum") {
    const allowed = type.values.map((x) => `"${x}"`).join(" | ");
    if (typeof v !== "string") {
      return { ok: false, message: `${lead}${where} expected one of ${allowed}, got ${typeName(v)}` };
    }
    const strErr = stringContentError(v, lead, where);
    if (strErr) return { ok: false, message: strErr };
    if (!type.values.includes(v)) {
      return { ok: false, message: `${lead}${where} must be one of ${allowed}, got "${v}"` };
    }
    return { ok: true, value: v };
  }
  if (type.kind === "array") {
    if (!Array.isArray(v)) {
      return { ok: false, message: `${lead}${where} expected an array, got ${typeName(v)}` };
    }
    const out: RecordValue[] = [];
    for (let i = 0; i < v.length; i += 1) {
      const el = checkAt(`${path}[${i}]`, v[i], type.element, style);
      if (!el.ok) return el;
      out.push(el.value);
    }
    return { ok: true, value: out };
  }
  if (type.kind === "record") {
    if (v === null || typeof v !== "object" || Array.isArray(v)) {
      return { ok: false, message: `${lead}${where} expected an object, got ${typeName(v)}` };
    }
    const rec = v as Record<string, unknown>;
    const out: { [key: string]: RecordValue } = {};
    for (const f of type.fields) {
      const fp = path ? `${path}.${f.name}` : f.name;
      // A key that is absent or `null` means absent; an absent required field is an
      // error. `hasOwn` (not `f.name in rec`) so an inherited member — `toString`,
      // `constructor` — never reads as a present field.
      if (!hasOwn(rec, f.name) || rec[f.name] === null) {
        if (f.optional) continue;
        return {
          ok: false,
          message: style === "script"
            ? `missing required field "${fp}"`
            : `prompt response is missing required field "${fp}"`,
        };
      }
      const fv = checkAt(fp, rec[f.name], f.type, style);
      if (!fv.ok) return fv;
      setField(out, f.name, fv.value);
    }
    // Unknown keys are dropped (not copied into `out`).
    return { ok: true, value: out };
  }
  // type_ref: `returns` strings never contain one (rejected at parse); defensive.
  return { ok: false, message: `${lead}${where} has an unresolved type reference` };
}

/**
 * Check a parsed JSON value against a type. On success the returned value is
 * canonical: keys in declared order, absent optionals omitted, unknown keys
 * dropped. A failure is a deterministic post-processing error and is not retried.
 * `style` selects the error wording (defaults to the prompt form).
 */
export function checkValue(value: unknown, type: TypeExpr, style: CheckStyle = "prompt"): CheckResult {
  return checkAt("", value, type, style);
}

/**
 * Strictly parse and check a typed script's trimmed stdout against `type`: it
 * must be exactly one JSON value, with no fenced-block or prose extraction —
 * that stays specific to prompts, because agents wrap JSON in prose and scripts
 * should not. `label` names the declaration for the error (`script "load"
 * returns Config`). Invalid JSON or a shape mismatch returns a message with the
 * nested path; success returns the canonical record value. Not retried.
 */
export function parseScriptResult(
  text: string,
  type: TypeExpr,
  label: string,
): CheckResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch (e) {
    return { ok: false, message: `${label}: not valid JSON: ${(e as Error).message}` };
  }
  const checked = checkValue(parsed, type, "script");
  if (!checked.ok) return { ok: false, message: `${label}: ${checked.message}` };
  return checked;
}

/**
 * Parse and check one entry-def argument that arrived as text from outside the
 * program (`jaiph run` / `serve` / `jaiph mcp`) against its declared parameter
 * type (typed-records 7/11). This is the one place outside prompts and scripts
 * where text becomes a record, because the text comes from outside: the trimmed
 * argument must be exactly one JSON value matching `type` — the strict
 * script-result rule, no prose extraction. `type_ref`s are expanded against
 * `modulePath` / `world`. Returns the canonical value, or a message prefixed
 * `argument "<name>": …`.
 */
export function checkEntryArg(
  world: TypeWorld,
  modulePath: string,
  paramName: string,
  type: TypeExpr,
  text: string,
): { ok: true; value: RecordValue; type: TypeExpr } | { ok: false; error: string } {
  const label = `argument "${paramName}"`;
  const expanded = expandType(type, modulePath, world);
  if (!expanded.ok) {
    const name = type.kind === "type_ref" ? type.name : "the declared type";
    return { ok: false, error: `${label}: ${expandErrorMessage(expanded.error, name)}` };
  }
  const parsed = parseScriptResult(text, expanded.type, label);
  return parsed.ok ? { ok: true, value: parsed.value, type: expanded.type } : { ok: false, error: parsed.message };
}

/** The subset of the runtime `Scope` the typed-parameter binders mutate. */
export interface EntryBindScope {
  vars: Map<string, string>;
  records?: Map<string, RecordValue>;
}

/** Bind one checked typed parameter: a record / array into `records`, a scalar into `vars`. */
function bindCheckedParam(scope: EntryBindScope, name: string, value: RecordValue, type: TypeExpr): void {
  if (type.kind === "record") {
    bindTypedCapture((scope.records ??= new Map()), scope.vars, name, value as { [key: string]: RecordValue }, type.fields);
  } else if (value !== null && typeof value === "object") {
    (scope.records ??= new Map()).set(name, value);
    scope.vars.delete(name);
  } else {
    scope.vars.set(name, canonicalText(value));
  }
}

/**
 * Bind entry-def arguments (from `jaiph run` / `serve` / `jaiph mcp`) to the
 * declared parameters by position. A typed parameter's text is parsed and checked
 * against its type via {@link checkEntryArg}, binding a record / array into
 * `records` (field access reads it) or a scalar into `vars`; a failure names the
 * parameter and the caller runs no step. An untyped parameter binds text verbatim.
 */
export function bindEntryArgs(
  scope: EntryBindScope,
  def: Def,
  filePath: string,
  args: string[],
  world: TypeWorld,
): { ok: true } | { ok: false; error: string } {
  const optional = new Set(def.paramOptional ?? []);
  for (let i = 0; i < def.params.length; i += 1) {
    const name = def.params[i]!;
    // A positional argument left off the entry (`jaiph run x.jh repo` with `who`
    // undeclared past the end) is omitted. A missing optional parameter is absent
    // (left unbound); a missing required one fails before any step runs — the same
    // path and exit behaviour as a typed-argument error (rule 5).
    if (i >= args.length) {
      if (optional.has(name)) continue;
      return { ok: false, error: `missing argument "${name}"` };
    }
    // An empty positional slot (a non-trailing omitted optional, which the MCP /
    // serve argv builder leaves as "") is absent. An explicit JSON value — `""`
    // for a `string?`, or any record / array JSON — is present and checked below.
    if (args[i] === "" && optional.has(name)) continue;
    const declared = def.paramTypes?.[name];
    if (declared === undefined) {
      scope.vars.set(name, args[i]!);
      continue;
    }
    const res = checkEntryArg(world, filePath, name, declared, args[i]!);
    if (!res.ok) return { ok: false, error: res.error };
    bindCheckedParam(scope, name, res.value, res.type);
  }
  return { ok: true };
}

/**
 * Re-materialize a called def's record / array-typed parameters from their
 * canonical-JSON argv (already bound as strings in `scope.vars`) into `records`,
 * so `r.field` reads the record inside the callee. A record widens to canonical
 * JSON when passed to a def, so this is our own value, not outside text; the
 * compiler proved the shape, so a parse failure is defensive and leaves the string
 * binding untouched. Untyped parameters keep their string binding.
 */
export function materializeTypedParams(scope: EntryBindScope, def: Def, filePath: string, world: TypeWorld): void {
  if (def.paramTypes === undefined) return;
  for (const name of def.params) {
    const declared = def.paramTypes[name];
    if (declared === undefined) continue;
    const text = scope.vars.get(name);
    if (text === undefined) continue;
    const res = checkEntryArg(world, filePath, name, declared, text);
    if (res.ok) bindCheckedParam(scope, name, res.value, res.type);
  }
}

/** `script "name" returns T` prefix for a typed script's runtime error messages. */
export function scriptReturnsLabel(script: { name: string; returns?: string; returnsRef?: TypeRef }): string {
  const t = script.returnsRef
    ? (script.returnsRef.alias ? `${script.returnsRef.alias}.${script.returnsRef.name}` : script.returnsRef.name)
    : script.returns;
  return `script "${script.name}" returns ${t}`;
}

/**
 * Resolve a typed script's `returns T` and strictly check `text` (its trimmed
 * stdout) against it, with no extraction. Returns the canonical record on
 * success, or a message naming the declaration and the JSON path. The runtime
 * calls this only for a status-0 result and wraps the outcome in a StepResult.
 */
export function checkScriptReturns(
  world: TypeWorld,
  script: { name: string; returns?: string; returnsRef?: TypeRef },
  filePath: string,
  text: string,
): { ok: true; value: RecordValue } | { ok: false; error: string } {
  const label = scriptReturnsLabel(script);
  const schemaRes = resolveReturnsSchema(script.returns, script.returnsRef, filePath, world);
  if (!schemaRes.ok) return { ok: false, error: `${label}: ${schemaRes.error}` };
  const recordType: TypeExpr = { kind: "record", fields: schemaRes.fields ?? [] };
  const parsed = parseScriptResult(text, recordType, label);
  return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, error: parsed.message };
}

/** Canonicalise a value that already matches `type` (keys ordered, optionals/unknowns dropped). */
function canonicalize(value: unknown, type: TypeExpr): RecordValue {
  if (type.kind === "record") {
    const rec = (value ?? {}) as Record<string, unknown>;
    const out: { [key: string]: RecordValue } = {};
    for (const f of type.fields) {
      if (!hasOwn(rec, f.name) || rec[f.name] === null || rec[f.name] === undefined) continue;
      setField(out, f.name, canonicalize(rec[f.name], f.type));
    }
    return out;
  }
  if (type.kind === "array") {
    const arr = Array.isArray(value) ? value : [];
    return arr.map((el) => canonicalize(el, type.element));
  }
  return value as RecordValue;
}

/** Compact JSON in canonical order: no whitespace, keys as the type declares them. */
export function canonicalJson(value: unknown, type: TypeExpr): string {
  return JSON.stringify(canonicalize(value, type));
}

/**
 * Bind a checked record as the record value itself. The name lives in `records`
 * (not `vars`); the parsed, canonical value is walked on every field read, so no
 * read re-parses JSON. The legacy `${capture}_${field}` string exports are kept
 * in `vars` for compatibility — a scalar / enum as its text, a record or array
 * as canonical JSON, and an absent optional as "".
 */
export function bindTypedCapture(
  records: Map<string, RecordValue>,
  vars: Map<string, string>,
  captureName: string,
  record: { [key: string]: RecordValue },
  fields: TypeField[],
): void {
  records.set(captureName, record);
  vars.delete(captureName);
  for (const field of fields) {
    const key = `${captureName}_${field.name}`;
    if (!Object.prototype.hasOwnProperty.call(record, field.name)) {
      vars.set(key, "");
    } else if (field.type.kind === "record" || field.type.kind === "array") {
      vars.set(key, canonicalJson(record[field.name], field.type));
    } else {
      vars.set(key, String(record[field.name]));
    }
  }
}

/** Walk `segments` into a record value; `undefined` means an absent (optional) field. */
function walkRecord(value: RecordValue, segments: string[]): RecordValue | undefined {
  let cur: RecordValue = value;
  for (const seg of segments) {
    if (cur !== null && typeof cur === "object" && !Array.isArray(cur) && hasOwn(cur, seg)) {
      cur = (cur as { [key: string]: RecordValue })[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

/** A record value as text: a record / array widens to canonical JSON, a scalar to its text. */
export function canonicalText(value: RecordValue): string {
  return value !== null && typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * The value at `base`.`segments` in `records`, or `undefined` when `base` is not
 * a record binding (the caller then falls back to `vars` / `env`). An absent
 * optional field reads as `undefined` here; callers that need text map it to "".
 */
export function readRecordValue(
  records: Map<string, RecordValue>,
  base: string,
  segments: string[],
): RecordValue | undefined {
  const rec = records.get(base);
  if (rec === undefined) return undefined;
  return walkRecord(rec, segments);
}

/**
 * The canonical text of `base`.`segments`, or `undefined` when `base` is not a
 * record binding. An absent optional field reads as "". The stored value is
 * already canonical (declared key order, optionals dropped), so stringifying it
 * is canonical JSON and no read re-parses the agent's original text.
 */
export function readRecordText(
  records: Map<string, RecordValue>,
  base: string,
  segments: string[],
): string | undefined {
  const rec = records.get(base);
  if (rec === undefined) return undefined;
  const v = walkRecord(rec, segments);
  return v === undefined ? "" : canonicalText(v);
}

/**
 * A `${base.seg…}` resolver bound to a scope's records map, for `interpolate`:
 * `${r}` / `${r.a.b}` read the stored canonical value. `undefined` for a
 * non-record base so the lookup falls through to `vars` / `env`.
 */
export function recordPathResolver(
  records: Map<string, RecordValue> | undefined,
): (base: string, segments: string[]) => string | undefined {
  return (base, segments) => (records ? readRecordText(records, base, segments) : undefined);
}

/** The record path of a const RHS that is exactly one whole-string interpolation (`${r}`, `${r.a.b}`). */
const WHOLE_INTERP_RE = /^\$\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\}$/;
export function wholeInterpolationPath(decodedRaw: string): string | undefined {
  return WHOLE_INTERP_RE.exec(decodedRaw)?.[1];
}

/**
 * `const r2 = r` / `const f = r.meta`: when a const RHS is a whole-string
 * interpolation of a record path whose value is a record or array, bind that
 * value into `records` under `name` (so later `r2.a.b` reads walk it) and return
 * `true`. Returns `false` for a non-record path or a scalar leaf, so the caller
 * binds a plain string instead.
 */
export function bindRecordConst(
  records: Map<string, RecordValue> | undefined,
  vars: Map<string, string>,
  name: string,
  decodedRaw: string,
): boolean {
  const path = wholeInterpolationPath(decodedRaw);
  if (path === undefined || !records) return false;
  const [base, ...segments] = path.split(".");
  if (!records.has(base!)) return false;
  const value = readRecordValue(records, base!, segments);
  if (value === null || typeof value !== "object") return false;
  records.set(name, value);
  vars.delete(name);
  return true;
}

function describeFields(fields: TypeField[]): string {
  return fields.map((f) => `${f.name}${f.optional ? " (optional)" : ""}: ${describeType(f.type)}`).join(", ");
}

function describeType(type: TypeExpr): string {
  if (type.kind === "scalar") return type.type;
  if (type.kind === "enum") return `one of ${type.values.map((v) => `"${v}"`).join(", ")}`;
  if (type.kind === "record") return `an object with { ${describeFields(type.fields)} }`;
  if (type.kind === "array") {
    return type.element.kind === "record"
      ? `an array of objects, each with { ${describeFields(type.element.fields)} }`
      : `an array of ${describeType(type.element)}`;
  }
  return type.alias ? `${type.alias}.${type.name}` : type.name;
}

/**
 * The instruction appended to the prompt body telling the agent what JSON to
 * return. Nested records, arrays, enums, and optional fields are described in
 * plain words, one line per top-level field, so agents produce them reliably.
 */
export function describeSchema(fields: TypeField[]): string {
  const head = "\n\nRespond with exactly one line of valid JSON (no markdown, no explanation)";
  if (fields.length === 0) return `${head}: {}`;
  const lines = fields.map((f) => `- ${f.name}${f.optional ? " (optional)" : ""}: ${describeType(f.type)}`);
  return `${head} with these fields:\n${lines.join("\n")}`;
}
