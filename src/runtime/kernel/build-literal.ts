// Runtime builder for record / array literals (typed-records 5/11). Split out of
// `node-workflow-runtime.ts` (analyzability line cap): the value is built field
// by field, nested literals depth first. A plain (non-`async`) field is a force
// site run in source order — its output handle is read in full and the field
// holds the value (a typed call's / prompt's record, otherwise its text — never a
// handle). A field value may be `async call()` (typed-records follow-up): every
// `async` field starts in source order and the literal joins them all before it
// is built, so a fan-out runs concurrently. If a field fails, the literal step
// fails with the first failing field in SOURCE order (not the first to finish),
// its path prefixed to the error (`responses.agent2: …`). The finished value is
// canonical: fields in declared order, data fields keeping their JS type.

import type { Coalesce, EnvDeclDef, Expr } from "../../types";
import { classifyLiteralField } from "../../literal-field";
import { parseFieldPath, resolveIndexNames } from "../../field-path";
import { readRecordValue } from "./record-path";
import { type RecordValue } from "./schema";
import type { StepResult } from "./runtime-mock";

/** Temporary capture name used while building a producing field. */
export const RECLIT_FIELD_CAPTURE = "__reclit_field__";

/** Prefix a failing step's error with a record-literal field path (`responses.agent2: …`). */
export function prefixStepError(path: string, result: StepResult): StepResult {
  if (!path) return result;
  return { ...result, error: result.error ? `${path}: ${result.error}` : path };
}

/** The scope fields the builder reads (a structural subset of the runtime `Scope`). */
export interface LiteralScope {
  records?: Map<string, RecordValue>;
  vars: Map<string, string>;
  /** Names bound to an absent optional value (optional values) — see runtime `Scope.absent`. */
  absent?: Set<string>;
}

type EvalResult =
  | { ok: true; value: string; output: string; record?: RecordValue }
  | { ok: false; result: StepResult; output: string };

type InterpResult = { ok: true; value: string } | { ok: false; result: StepResult };

/** An `async` field value (`{ a: async f() }` / `{ a: async prompt … }`). */
type AsyncExpr = Extract<Expr, { kind: "call" | "prompt" }>;

/** The runtime callbacks the builder needs: interpolation, producing-value evaluation,
 *  and starting an `async` field in its own branch / child step. */
export interface LiteralBuildHost<S extends LiteralScope> {
  interpolate(scope: S, text: string): Promise<InterpResult>;
  evaluate(scope: S, expr: Expr, captureName: string | undefined, io: unknown): Promise<EvalResult>;
  /** Start an `async` field: launch `expr` in its own branch (labelled `path` in the
   *  run tree) and return a promise that settles to its result. Never awaited by the
   *  caller before the field list is fully walked, so the fan-out runs concurrently. */
  startAsync(scope: S, expr: AsyncExpr, path: string, io: unknown): Promise<EvalResult>;
}

export type BuildResult =
  | { ok: true; value: RecordValue; output: string }
  | { ok: false; result: StepResult; output: string };

/**
 * One field's build result. `absent` marks an optional field whose value is an
 * absent optional source (optional values) — the record builder omits the key.
 */
type FieldResult =
  | { ok: true; value: RecordValue; output: string; absent?: false }
  | { ok: true; absent: true; output: string }
  | { ok: false; result: StepResult; output: string };

/**
 * How to place a field's value into the finished literal. A `pending` slot points
 * at its entry in the source-ordered `pending` list (resolved after the join);
 * `record` / `array` slots mirror a nested literal's structure.
 */
type Slot =
  | { kind: "pending"; index: number }
  | { kind: "record"; fields: { name: string; slot: Slot }[] }
  | { kind: "array"; slots: Slot[] };

/** Walk state: the source-ordered field settlements, and the sync-failure stop flag. */
interface PlanState {
  pending: { settle: Promise<FieldResult> }[];
  /** A plain (sync) field failed: later fields do not run, matching the single-field rule. */
  stopped: boolean;
}

/** Convert a producing/async `EvalResult` into a `FieldResult`, prefixing `path` on failure. */
function evalToField(path: string, r: EvalResult): FieldResult {
  if (!r.ok) return { ok: false, result: prefixStepError(path, r.result), output: "" };
  return { ok: true, value: r.record !== undefined ? r.record : r.value, output: "" };
}

/** Build a `record_lit` / `array_lit` value; `path` prefixes a field failure. */
export async function buildLiteralValue<S extends LiteralScope>(
  host: LiteralBuildHost<S>,
  scope: S,
  expr: Extract<Expr, { kind: "record_lit" | "array_lit" }>,
  io: unknown,
  path = "",
): Promise<BuildResult> {
  const state: PlanState = { pending: [], stopped: false };
  const slot = await planLiteral(host, scope, expr, io, path, state);
  // Join every field (plain and async) in source order — no cancellation.
  let output = "";
  const results: FieldResult[] = [];
  for (const p of state.pending) {
    const fr = await p.settle;
    results.push(fr);
    output += fr.output;
  }
  // First failure in SOURCE order wins (the pending list is in source order).
  for (const fr of results) {
    if (!fr.ok) return { ok: false, result: fr.result, output };
  }
  return { ok: true, value: assemble(slot, results), output };
}

/** Walk a literal in source order: start async fields, run plain fields, recurse into nested literals. */
async function planLiteral<S extends LiteralScope>(
  host: LiteralBuildHost<S>,
  scope: S,
  expr: Extract<Expr, { kind: "record_lit" | "array_lit" }>,
  io: unknown,
  path: string,
  state: PlanState,
): Promise<Slot> {
  if (expr.kind === "record_lit") {
    const fields: { name: string; slot: Slot }[] = [];
    for (const field of expr.fields) {
      if (state.stopped) break;
      const fp = path ? `${path}.${field.name}` : field.name;
      fields.push({ name: field.name, slot: await planField(host, scope, field.value, io, fp, state) });
    }
    return { kind: "record", fields };
  }
  const slots: Slot[] = [];
  for (let i = 0; i < expr.elements.length; i += 1) {
    if (state.stopped) break;
    slots.push(await planField(host, scope, expr.elements[i]!, io, `${path}[${i}]`, state));
  }
  return { kind: "array", slots };
}

/** Plan one field: a nested literal recurses, an `async` call starts now, a plain field runs now. */
async function planField<S extends LiteralScope>(
  host: LiteralBuildHost<S>,
  scope: S,
  value: Expr,
  io: unknown,
  path: string,
  state: PlanState,
): Promise<Slot> {
  if (value.kind === "record_lit" || value.kind === "array_lit") {
    return planLiteral(host, scope, value, io, path, state);
  }
  if ((value.kind === "call" || value.kind === "prompt") && value.async) {
    // Start the branch now and keep its promise; the join below awaits it in
    // source order. `startAsync` owns the branch and its run-tree child step.
    const index = state.pending.length;
    const settle = host.startAsync(scope, value, path, io).then((r) => evalToField(path, r));
    state.pending.push({ settle });
    return { kind: "pending", index };
  }
  // Plain field: run it to completion now so plain fields stay sequential and in
  // source order. A failure stops the remaining fields.
  const fr = await buildFieldValue(host, scope, value, io, path);
  const index = state.pending.length;
  state.pending.push({ settle: Promise.resolve(fr) });
  if (!fr.ok) state.stopped = true;
  return { kind: "pending", index };
}

/** Assemble the finished value from the slot tree and the joined (all-ok) field results. */
function assemble(slot: Slot, results: FieldResult[]): RecordValue {
  if (slot.kind === "pending") {
    const fr = results[slot.index]!;
    // An ok field is either a value or an absent marker; absence is dropped by the
    // record/array walk below, so this branch only sees value fields.
    return (fr as { value: RecordValue }).value;
  }
  if (slot.kind === "record") {
    const out: { [key: string]: RecordValue } = {};
    for (const f of slot.fields) {
      // An optional field whose value is an absent optional source omits the key
      // (optional values); canonical JSON therefore drops it.
      if (isAbsent(f.slot, results)) continue;
      // `defineProperty`, not `out[name] = …`: the compiler rejects a reserved
      // field name (`__proto__`), but a `--raw` run reloads without validation,
      // so a literal field named `__proto__` must still not swap the prototype.
      Object.defineProperty(out, f.name, { value: assemble(f.slot, results), writable: true, enumerable: true, configurable: true });
    }
    return out;
  }
  const arr: RecordValue[] = [];
  for (const s of slot.slots) {
    // Array elements cannot be optional (compiler-enforced); skip defensively.
    if (isAbsent(s, results)) continue;
    arr.push(assemble(s, results));
  }
  return arr;
}

/** True when a pending slot resolved to an absent optional source. */
function isAbsent(slot: Slot, results: FieldResult[]): boolean {
  return slot.kind === "pending" && results[slot.index]!.ok === true && (results[slot.index] as { absent?: boolean }).absent === true;
}

/** One field's build result (exported for the comprehension builder, which reuses this). */
export type { FieldResult };

/** Build one plain (non-async) field value; `path` prefixes a failure. */
export async function buildFieldValue<S extends LiteralScope>(
  host: LiteralBuildHost<S>,
  scope: S,
  expr: Expr,
  io: unknown,
  path: string,
): Promise<FieldResult> {
  if (expr.kind === "literal") {
    const cls = classifyLiteralField(expr.raw);
    if (cls?.kind === "number") return { ok: true, value: cls.value, output: "" };
    if (cls?.kind === "boolean") return { ok: true, value: cls.value, output: "" };
    if (cls?.kind === "ref") {
      const { base, hops } = parseFieldPath(cls.path);
      const resolved = resolveIndexNames(hops, (n) => scope.vars.get(n));
      // An optional field value that is an absent optional source omits the key.
      if (scope.absent?.has(base)) return { ok: true, absent: true, output: "" };
      const rv = scope.records ? readRecordValue(scope.records, base, resolved) : undefined;
      if (scope.records?.has(base) && rv === undefined) return { ok: true, absent: true, output: "" };
      // A record / array, number, or boolean leaf keeps its JSON type (a `boolean`
      // field is never copied as the text "true"); a string leaf goes through
      // interpolation below.
      if (rv !== undefined && rv !== null && typeof rv !== "string") return { ok: true, value: rv, output: "" };
      const ir = await host.interpolate(scope, `\${${cls.path}}`);
      if (!ir.ok) return { ok: false, result: prefixStepError(path, ir.result), output: "" };
      return { ok: true, value: ir.value, output: "" };
    }
    const inner = cls?.kind === "string" ? cls.inner : expr.raw;
    const ir = await host.interpolate(scope, inner);
    if (!ir.ok) return { ok: false, result: prefixStepError(path, ir.result), output: "" };
    return { ok: true, value: ir.value, output: "" };
  }
  if (expr.kind === "coalesce") {
    const typed = typedCoalesceScalar(scope, expr.coalesce);
    if (typed !== undefined) return { ok: true, value: typed, output: "" };
  }
  // Producing field (call / inline script / match / prompt): a force site.
  const r = await host.evaluate(scope, expr, RECLIT_FIELD_CAPTURE, io);
  if (!r.ok) return { ok: false, result: prefixStepError(path, r.result), output: r.output };
  if (expr.kind === "prompt") {
    // A captured prompt binds into the scope; read its record (typed `returns`)
    // or text, then drop the temporary binding and its field exports.
    const rec = scope.records?.get(RECLIT_FIELD_CAPTURE);
    const value: RecordValue = rec !== undefined ? rec : (scope.vars.get(RECLIT_FIELD_CAPTURE) ?? r.value);
    scope.records?.delete(RECLIT_FIELD_CAPTURE);
    for (const k of [...scope.vars.keys()]) {
      if (k === RECLIT_FIELD_CAPTURE || k.startsWith(`${RECLIT_FIELD_CAPTURE}_`)) scope.vars.delete(k);
    }
    return { ok: true, value, output: r.output };
  }
  return { ok: true, value: r.record !== undefined ? r.record : r.value, output: r.output };
}

/**
 * The number / boolean a `<path> ?? <default>` field resolves to, so the literal
 * keeps the JSON type: a present record leaf that is a number or boolean, or —
 * when the source is absent — a number / boolean literal default (the compiler
 * only accepts one for a `number` / `boolean` source). A present source held as
 * text (a `count: number?` parameter) converts too when the default is a number
 * / boolean literal, so the field's type does not depend on whether the value
 * was passed. `undefined` for any other case; the caller then evaluates the
 * coalesce as before (text or record).
 */
function typedCoalesceScalar(scope: LiteralScope, coalesce: Coalesce): number | boolean | undefined {
  const { base, hops } = parseFieldPath(coalesce.source);
  let absent = scope.absent?.has(base) === true;
  if (!absent && scope.records?.has(base)) {
    const rv = readRecordValue(scope.records, base, resolveIndexNames(hops, (n) => scope.vars.get(n)));
    if (typeof rv === "number" || typeof rv === "boolean") return rv;
    absent = rv === undefined;
  }
  if (coalesce.default.kind !== "literal") return undefined;
  const cls = classifyLiteralField(coalesce.default.raw);
  if (cls?.kind !== "number" && cls?.kind !== "boolean") return undefined;
  if (absent) return cls.value;
  const text = hops.length === 0 ? scope.vars.get(base) : undefined;
  if (text === undefined) return undefined;
  if (cls.kind === "boolean") return text === "true" ? true : text === "false" ? false : undefined;
  return text.trim() !== "" && String(Number(text)) === text ? Number(text) : undefined;
}

/** Module file → its record / array literal consts (`const roster: [Tier] = [ … ]`), name → value. */
export type ModuleConsts = Map<string, Map<string, RecordValue>>;

/**
 * Build every module's record / array literal consts in declaration order, so a
 * literal may reference an earlier one (`build` sees the records built so far).
 * The literals are data only, so no step runs. Fails with the first const that
 * cannot be built (an unchecked `--raw` run).
 */
export async function buildModuleConsts(
  modules: Iterable<[string, { ast: { envDecls?: EnvDeclDef[] } }]>,
  build: (filePath: string, records: Map<string, RecordValue>, literal: NonNullable<EnvDeclDef["literal"]>) => Promise<BuildResult>,
): Promise<{ ok: true; consts: ModuleConsts } | { ok: false; error: string }> {
  const consts: ModuleConsts = new Map();
  for (const [filePath, node] of modules) {
    const records = new Map<string, RecordValue>();
    for (const decl of node.ast.envDecls ?? []) {
      if (decl.literal === undefined) continue;
      const built = await build(filePath, records, decl.literal);
      if (!built.ok) return { ok: false, error: `const ${decl.name}: ${built.result.error ?? "could not be built"}` };
      records.set(decl.name, built.value);
    }
    if (records.size > 0) consts.set(filePath, records);
  }
  return { ok: true, consts };
}

/** A fresh copy of a module's record consts minus `shadowed` names, or undefined when it has none. */
export function moduleConstRecords(
  consts: ModuleConsts | undefined,
  filePath: string,
  shadowed: readonly string[] = [],
): Map<string, RecordValue> | undefined {
  const own = consts?.get(filePath);
  if (own === undefined) return undefined;
  const out = new Map(own);
  for (const name of shadowed) out.delete(name);
  return out;
}
