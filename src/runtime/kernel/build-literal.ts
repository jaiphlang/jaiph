// Runtime builder for record / array literals (typed-records 5/11). Split out of
// `node-workflow-runtime.ts` (analyzability line cap): the value is built field
// by field, in source order, nested literals depth first. A producing field is a
// force site — its output handle is read in full and the field holds the value (a
// typed call's / prompt's record, otherwise its text — never a handle). If a
// field fails, later fields do not run and the step fails with the field path
// prefixed to the error (`responses.agent2: …`). The finished value is canonical:
// fields in declared order, data fields keeping their JS type.

import type { Expr } from "../../types";
import { classifyLiteralField } from "../../literal-field";
import { readRecordValue, type RecordValue } from "./schema";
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

/** The two runtime callbacks the builder needs (interpolation and producing-value evaluation). */
export interface LiteralBuildHost<S extends LiteralScope> {
  interpolate(scope: S, text: string): Promise<InterpResult>;
  evaluate(scope: S, expr: Expr, captureName: string | undefined, io: unknown): Promise<EvalResult>;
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

/** Build a `record_lit` / `array_lit` value; `path` prefixes a field failure. */
export async function buildLiteralValue<S extends LiteralScope>(
  host: LiteralBuildHost<S>,
  scope: S,
  expr: Extract<Expr, { kind: "record_lit" | "array_lit" }>,
  io: unknown,
  path = "",
): Promise<BuildResult> {
  let output = "";
  if (expr.kind === "record_lit") {
    const out: { [key: string]: RecordValue } = {};
    for (const field of expr.fields) {
      const fp = path ? `${path}.${field.name}` : field.name;
      const fr = await buildFieldValue(host, scope, field.value, io, fp);
      output += fr.output;
      if (!fr.ok) return { ok: false, result: fr.result, output };
      // An optional field whose value is an absent optional source omits the key
      // (optional values); canonical JSON therefore drops it, as for a prompt /
      // script record with that field absent.
      if (fr.absent) continue;
      // `defineProperty`, not `out[name] = …`: the compiler rejects a reserved
      // field name (`__proto__`), but a `--raw` run reloads without validation,
      // so a literal field named `__proto__` must still not swap the prototype.
      Object.defineProperty(out, field.name, { value: fr.value, writable: true, enumerable: true, configurable: true });
    }
    return { ok: true, value: out, output };
  }
  const out: RecordValue[] = [];
  for (let i = 0; i < expr.elements.length; i += 1) {
    const er = await buildFieldValue(host, scope, expr.elements[i]!, io, `${path}[${i}]`);
    output += er.output;
    if (!er.ok) return { ok: false, result: er.result, output };
    // Array elements cannot be optional (compiler-enforced), so `absent` never
    // fires here; guard defensively for the type and skip if it somehow does.
    if (er.absent) continue;
    out.push(er.value);
  }
  return { ok: true, value: out, output };
}

/** Build one field value; `path` prefixes a failure. */
async function buildFieldValue<S extends LiteralScope>(
  host: LiteralBuildHost<S>,
  scope: S,
  expr: Expr,
  io: unknown,
  path: string,
): Promise<FieldResult> {
  if (expr.kind === "record_lit" || expr.kind === "array_lit") {
    return buildLiteralValue(host, scope, expr, io, path);
  }
  if (expr.kind === "literal") {
    const cls = classifyLiteralField(expr.raw);
    if (cls?.kind === "number") return { ok: true, value: cls.value, output: "" };
    if (cls?.kind === "boolean") return { ok: true, value: cls.value, output: "" };
    if (cls?.kind === "ref") {
      const [base, ...segments] = cls.path.split(".");
      // An optional field value that is an absent optional source omits the key.
      if (scope.absent?.has(base!)) return { ok: true, absent: true, output: "" };
      const rv = scope.records ? readRecordValue(scope.records, base!, segments) : undefined;
      if (scope.records?.has(base!) && rv === undefined) return { ok: true, absent: true, output: "" };
      if (rv !== undefined && rv !== null && typeof rv === "object") return { ok: true, value: rv, output: "" };
      const ir = await host.interpolate(scope, `\${${cls.path}}`);
      if (!ir.ok) return { ok: false, result: prefixStepError(path, ir.result), output: "" };
      return { ok: true, value: ir.value, output: "" };
    }
    const inner = cls?.kind === "string" ? cls.inner : expr.raw;
    const ir = await host.interpolate(scope, inner);
    if (!ir.ok) return { ok: false, result: prefixStepError(path, ir.result), output: "" };
    return { ok: true, value: ir.value, output: "" };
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
