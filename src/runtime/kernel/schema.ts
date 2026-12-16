// Runtime checker for typed prompts (`returns { field: type }`).
//
// The parser hands the runtime a `TypeExpr` tree (`src/prompt-schema.ts`); no
// type text is parsed here. This file owns the runtime-only concerns:
// extracting a JSON object from the agent's raw text (`extractJson`), checking
// and canonicalising it against a type (`checkValue` / `canonicalJson`), and
// describing the shape to the agent (`describeSchema`).

import { optionalParamNames, printType, unwrapOptional, type TypeExpr, type TypeField, type SchemaField } from "../../prompt-schema";
import type { Def } from "../../types";
import { buildTypeWorld, expandErrorMessage, expandType, resolveReturnsType, type TypeWorld } from "../../type-world";

export { buildTypeWorld, type TypeWorld };

/**
 * Resolve a prompt's `returns` type to the schema fields the backend output is
 * checked against, expanding type names against `modulePath`'s types in
 * `world`. The compiler already validated it, so a failure here is defensive.
 */
export function resolveReturnsSchema(
  returns: TypeExpr | undefined,
  modulePath: string,
  world: TypeWorld,
): { ok: true; fields?: SchemaField[] } | { ok: false; error: string } {
  const res = resolveReturnsType(returns, modulePath, world, "prompt");
  if (!res.ok) return { ok: false, error: res.message };
  return { ok: true, fields: res.type?.kind === "record" ? res.type.fields : undefined };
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
  if (type.kind === "optional") return checkAt(path, v, type.type, style);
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
      // The reserved absent-argument marker is the host's own out-of-band "omitted"
      // signal; it must never arrive as data (a string value or record field) from
      // a prompt, script, or entry argument, or it could forge an omitted argument.
      if (v === ABSENT_ARG) return { ok: false, message: `${lead}${where} must not be the reserved absent-argument marker` };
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
      const slot = unwrapOptional(f.type);
      if (!hasOwn(rec, f.name) || rec[f.name] === null) {
        if (slot.optional) continue;
        return {
          ok: false,
          message: style === "script"
            ? `missing required field "${fp}"`
            : `prompt response is missing required field "${fp}"`,
        };
      }
      const fv = checkAt(fp, rec[f.name], slot.type, style);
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

/** True for parameter types whose positional argument is raw command-line text,
 *  not a JSON value: `string` / `string?` and string-literal enums. Adding such a
 *  type to a parameter never changes how it is quoted on a `jaiph run` line. */
function isRawTextEntryType(slot: TypeExpr): boolean {
  const type = unwrapOptional(slot).type;
  return type.kind === "enum" || (type.kind === "scalar" && type.type === "string");
}

/** Short phrase naming what a typed entry argument should have been, so a
 *  malformed-JSON argument says what was expected (`expected number, got "x"`)
 *  instead of leaking the engine's JSON-parser text. */
function expectedTypePhrase(type: TypeExpr): string {
  if (type.kind === "optional") return expectedTypePhrase(type.type);
  if (type.kind === "scalar") return type.type;
  if (type.kind === "enum") return `one of ${type.values.map((v) => `"${v}"`).join(" | ")}`;
  if (type.kind === "array") return "an array";
  if (type.kind === "record") return "an object";
  return "a value";
}

/**
 * Parse and check one entry-def argument that arrived as a JSON value from outside
 * the program (`jaiph run` for a `number` / `boolean` / record / array parameter,
 * or any typed `serve` / `jaiph mcp` value) against its declared parameter type
 * (typed-records 7/11). This is the one place outside prompts and scripts where
 * text becomes a record, because the text comes from outside: the trimmed argument
 * must be exactly one JSON value matching `type` — the strict script-result rule,
 * no prose extraction. A `string` / enum `jaiph run` argument is raw text and does
 * not pass through here (see {@link bindEntryArgs}). `type_ref`s are expanded
 * against `modulePath` / `world`. Returns the canonical value, or a message
 * prefixed `argument "<name>": …`.
 */
export function checkEntryArg(
  world: TypeWorld,
  modulePath: string,
  paramName: string,
  slot: TypeExpr,
  text: string,
): { ok: true; value: RecordValue; type: TypeExpr } | { ok: false; error: string } {
  const label = `argument "${paramName}"`;
  // An optional parameter's value is checked against its definite type.
  const type = unwrapOptional(slot).type;
  const expanded = expandType(type, modulePath, world);
  if (!expanded.ok) {
    const name = type.kind === "type_ref" ? type.name : "the declared type";
    return { ok: false, error: `${label}: ${expandErrorMessage(expanded.error, name)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    return { ok: false, error: `${label}: expected ${expectedTypePhrase(expanded.type)}, got ${JSON.stringify(text)}` };
  }
  const checked = checkValue(parsed, expanded.type, "script");
  // `checkValue` names the top level "root" (meaningful for a nested script path);
  // an entry argument is a single value, so the `argument "<name>"` label already
  // names it — drop the redundant "root " prefix.
  return checked.ok
    ? { ok: true, value: checked.value, type: expanded.type }
    : { ok: false, error: `${label}: ${checked.message.replace(/^root /, "")}` };
}

/**
 * The explicit "argument omitted" marker the MCP / serve argv builder places in a
 * non-trailing optional parameter's slot (named arguments become positional, so a
 * middle hole cannot simply be dropped the way a trailing one is).
 * {@link bindEntryArgs} reads it as absent. It is generated only by the argv
 * builder, never typed on a `jaiph run` command line, and `""` is a present empty
 * string — so an omitted argument is never confused with a present one.
 */
export const ABSENT_ARG = "__JAIPH_ARG_ABSENT__";

/**
 * The positional-argv wire form of a checked entry value, matching what
 * {@link bindEntryArgs} decodes: a `string` / enum value is its raw text (never
 * JSON-quoted); any other value is canonical JSON. The MCP / serve layer uses this
 * so a JSON string field reaches the run as the same raw text a `jaiph run`
 * command-line argument would, and binds identically.
 */
export function entryWireArg(type: TypeExpr, value: RecordValue): string {
  return isRawTextEntryType(type) ? (value as string) : canonicalJson(value, type);
}

/** The subset of the runtime `Scope` the typed-parameter binders mutate. */
export interface EntryBindScope {
  vars: Map<string, string>;
  records?: Map<string, RecordValue>;
  scalars?: Map<string, ScalarValue>;
  absent?: Set<string>;
  /** Names bound to an unresolved `async` handle (runtime `Scope.handles`). */
  handles?: Map<string, string>;
}

// --- `jaiph test` bindings: a test block's consts, captures, and field reads,
// layered onto a runtime root scope so test-step arguments and field reads
// resolve the way they do in a def body.

/**
 * A test block's bindings: every name's text in `vars` (what `expect_*`
 * compares), and a typed value (a record / array, number, or boolean capture or
 * field read) also in `records`.
 */
export type TestBindings = { vars: Map<string, string>; records: Map<string, RecordValue> };

/**
 * `scope` with a test block's bindings layered on top. A typed value (a record /
 * array, number, or boolean) binds through {@link bindValue} and a text name only
 * in `vars`, as the runtime scope requires.
 */
export function withTestBindings<S extends EntryBindScope>(scope: S, b: TestBindings | undefined): S {
  if (!b) return scope;
  const out: S = {
    ...scope,
    vars: new Map(scope.vars),
    records: new Map(scope.records ?? []),
    scalars: scope.scalars ? new Map(scope.scalars) : undefined,
  };
  for (const [name, text] of b.vars) {
    if (!b.records.has(name)) bindText(out, name, text);
  }
  for (const [name, value] of b.records) bindValue(out, name, value);
  return out;
}

/** A `jaiph test` call's outcome; `beforeFirstStep` marks an argument that failed to resolve or bind. */
export type TestCallResult = {
  status: number;
  output: string;
  error?: string;
  returnValue?: string;
  returnRecord?: RecordValue;
  beforeFirstStep?: boolean;
};

/** A `jaiph test` field read's value: a record / array as `record` plus its canonical text. */
export type TestReadResult = { ok: true; text: string; record?: RecordValue } | { ok: false; error: string; status?: number };

/** Bind one checked typed parameter: a record / array into `records`, a number / boolean typed (see {@link bindValue}). */
function bindCheckedParam(scope: EntryBindScope, name: string, value: RecordValue, type: TypeExpr): void {
  if (type.kind === "record") {
    bindTypedCapture(scope, name, value as { [key: string]: RecordValue }, type.fields);
  } else {
    bindValue(scope, name, value);
  }
}

/**
 * Bind entry-def arguments (from `jaiph run` / `serve` / `jaiph mcp`) to the
 * declared parameters by position. A `string` / `string?` / string-enum parameter
 * takes its argument as raw text, so adding a type to a parameter never changes how
 * it is quoted on a `jaiph run` command line; every other typed parameter takes one
 * JSON value (see {@link bindTypedEntryArg}). A record / array binds into `records`
 * (field access reads it), a scalar into `vars`; a failure names the parameter and
 * the caller runs no step. An untyped parameter binds text verbatim.
 */
export function bindEntryArgs(
  scope: EntryBindScope,
  def: Def,
  filePath: string,
  args: string[],
  world: TypeWorld,
): { ok: true } | { ok: false; error: string } {
  // A defaulted parameter (`name: T = default`, parameter defaults) is an optional
  // entry slot: an omitted argument takes the default, applied by `executeDef` when
  // it binds the parameters. Here it is treated exactly like a `T?` optional.
  const optional = new Set([...optionalParamNames(def.paramTypes), ...Object.keys(def.paramDefaults ?? {})]);
  for (let i = 0; i < def.params.length; i += 1) {
    const name = def.params[i]!;
    // An omitted parameter: a trailing argument left off the entry (fewer args than
    // params) or the explicit {@link ABSENT_ARG} marker the MCP / serve argv builder
    // leaves in a non-trailing optional's slot. A missing optional / defaulted one is
    // absent here (the default is bound later); a missing required one fails before
    // any step runs. An explicit `""` is a present empty string, not absent (rule 5).
    if (i >= args.length || args[i] === ABSENT_ARG) {
      if (optional.has(name)) continue;
      return { ok: false, error: `missing argument "${name}"` };
    }
    const slot = def.paramTypes?.[name];
    if (slot === undefined) {
      scope.vars.set(name, args[i]!);
      continue;
    }
    const declared = unwrapOptional(slot).type;
    const bound = bindTypedEntryArg(scope, world, filePath, name, declared, args[i]!);
    if (!bound.ok) return bound;
  }
  return { ok: true };
}

/**
 * Bind one typed positional entry argument. A `string` / `string?` / string-enum
 * parameter takes `text` as the raw argument, never JSON-decoded (`jaiph run f.jh
 * hello` binds `hello`; `jaiph run f.jh '"hi"'` binds `"hi"` with its quotes); an
 * enum checks the raw text against its members. A `number`, `boolean`, record, or
 * array parameter takes one JSON value through the strict {@link checkEntryArg}, as
 * a typed script result does.
 */
function bindTypedEntryArg(
  scope: EntryBindScope,
  world: TypeWorld,
  filePath: string,
  name: string,
  declared: TypeExpr,
  text: string,
): { ok: true } | { ok: false; error: string } {
  const label = `argument "${name}"`;
  const expanded = expandType(declared, filePath, world);
  if (!expanded.ok) {
    const tn = declared.kind === "type_ref" ? declared.name : "the declared type";
    return { ok: false, error: `${label}: ${expandErrorMessage(expanded.error, tn)}` };
  }
  const type = expanded.type;
  if (type.kind === "enum") {
    if (!type.values.includes(text)) {
      const allowed = type.values.map((v) => `"${v}"`).join(" | ");
      return { ok: false, error: `${label}: must be one of ${allowed}, got "${text}"` };
    }
    scope.vars.set(name, text);
    return { ok: true };
  }
  if (type.kind === "scalar" && type.type === "string") {
    scope.vars.set(name, text);
    return { ok: true };
  }
  const res = checkEntryArg(world, filePath, name, declared, text);
  if (!res.ok) return { ok: false, error: res.error };
  bindCheckedParam(scope, name, res.value, res.type);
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
    const slot = def.paramTypes[name];
    if (slot === undefined) continue;
    const declared = unwrapOptional(slot).type;
    const text = scope.vars.get(name);
    if (text === undefined) continue;
    const expanded = expandType(declared, filePath, world);
    // A `string` / enum parameter is raw text, never a JSON value, so it is left as
    // bound — re-parsing it would strip the quotes off a literal `"hi"` entry arg.
    if (expanded.ok && isRawTextEntryType(expanded.type)) continue;
    const res = checkEntryArg(world, filePath, name, declared, text);
    if (res.ok) bindCheckedParam(scope, name, res.value, res.type);
  }
}

/** `script "name" returns T` prefix for a typed script's runtime error messages. */
export function scriptReturnsLabel(script: { name: string; returns?: TypeExpr }): string {
  return `script "${script.name}" returns ${script.returns ? printType(script.returns) : ""}`;
}

/**
 * Resolve a typed script's `returns T` and strictly check `text` (its trimmed
 * stdout) against it, with no extraction. Returns the canonical record or list
 * on success, or a message naming the declaration and the JSON path. The runtime
 * calls this only for a status-0 result and wraps the outcome in a StepResult.
 */
export function checkScriptReturns(
  world: TypeWorld,
  script: { name: string; returns?: TypeExpr },
  filePath: string,
  text: string,
): { ok: true; value: RecordValue } | { ok: false; error: string } {
  return checkScriptText(world, script, filePath, scriptReturnsLabel(script), text);
}

/**
 * Resolve a typed script's `returns T` (a record or a list) and strictly check
 * `text` against it, prefixing any error with `label`. Shared by the live script
 * check and the `mock script` check.
 */
export function checkScriptText(
  world: TypeWorld,
  script: { returns?: TypeExpr },
  filePath: string,
  label: string,
  text: string,
): { ok: true; value: RecordValue } | { ok: false; error: string } {
  const res = resolveReturnsType(script.returns, filePath, world, "script");
  if (!res.ok) return { ok: false, error: `${label}: ${res.message}` };
  const parsed = parseScriptResult(text, res.type ?? { kind: "record", fields: [] }, label);
  return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, error: parsed.message };
}

/** Canonicalise a value that already matches `type` (keys ordered, optionals/unknowns dropped). */
function canonicalize(value: unknown, type: TypeExpr): RecordValue {
  if (type.kind === "optional") return canonicalize(value, type.type);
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
  scope: EntryBindScope,
  captureName: string,
  record: { [key: string]: RecordValue },
  fields: TypeField[],
): void {
  // Through `bindValue`, so a typed scalar of the same name (a shadowed
  // enclosing `n: number`) is cleared, not left to win a later copy by name.
  bindValue(scope, captureName, record);
  for (const field of fields) {
    const key = `${captureName}_${field.name}`;
    if (!Object.prototype.hasOwnProperty.call(record, field.name)) {
      scope.vars.set(key, "");
    } else if (unwrapOptional(field.type).type.kind === "record" || unwrapOptional(field.type).type.kind === "array") {
      scope.vars.set(key, canonicalJson(record[field.name], field.type));
    } else {
      scope.vars.set(key, String(record[field.name]));
    }
  }
}

/** A `number` / `boolean` binding's typed value, held next to its text (runtime `Scope.scalars`). */
export type ScalarValue = number | boolean;

/**
 * Bind `name` to a typed value: a record / array into `records`; a number /
 * boolean as its canonical text in `vars` plus the value itself in `scalars`, so
 * a copy by name keeps the JSON type while every text read is unchanged; a string
 * as text only. The name is cleared from the other maps, `absent`, and
 * `handles`, so a rebind never leaves a stale value of the wrong kind.
 */
export function bindValue(scope: EntryBindScope, name: string, value: RecordValue): void {
  if (value !== null && typeof value === "object") {
    clearName(scope, name);
    (scope.records ??= new Map()).set(name, value);
    return;
  }
  bindText(scope, name, canonicalText(value));
  if (typeof value === "number" || typeof value === "boolean") (scope.scalars ??= new Map()).set(name, value);
}

/** Bind `name` to plain text in `vars`, clearing any other binding of it. */
export function bindText(scope: EntryBindScope, name: string, text: string): void {
  clearName(scope, name);
  scope.vars.set(name, text);
}

/** Bind `name` to an absent optional value, clearing any other binding of it. */
export function bindAbsent(scope: EntryBindScope, name: string): void {
  clearName(scope, name);
  (scope.absent ??= new Set()).add(name);
}

/** Drop every binding of `name` (text, record, typed scalar, absence, handle) before a rebind. */
export function clearName(scope: EntryBindScope, name: string): void {
  scope.vars.delete(name);
  scope.records?.delete(name);
  scope.scalars?.delete(name);
  scope.absent?.delete(name);
  scope.handles?.delete(name);
}

/** A record value as text: a record / array widens to canonical JSON, a scalar to its text. */
export function canonicalText(value: RecordValue): string {
  return value !== null && typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** `name: description`, with ` (optional)` after the name of an optional field. */
function describeField(f: TypeField): string {
  const { type, optional } = unwrapOptional(f.type);
  return `${f.name}${optional ? " (optional)" : ""}: ${describeType(type)}`;
}

function describeFields(fields: TypeField[]): string {
  return fields.map(describeField).join(", ");
}

function describeType(type: TypeExpr): string {
  if (type.kind === "optional") return describeType(type.type);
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
  const lines = fields.map((f) => `- ${describeField(f)}`);
  return `${head} with these fields:\n${lines.join("\n")}`;
}
