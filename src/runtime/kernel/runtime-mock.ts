/**
 * Mock-body execution for `*.test.jh` workflow/rule/script mocks.
 *
 * Shell-kind mocks run `bash -c` in the runtime's working directory with the
 * mock's parameter names exposed as env vars. Steps-kind mocks dispatch back
 * into the runtime via `executeStepsBack` so that the mock body runs against
 * the runtime's full step interpreter.
 * Also holds the live typed-def return check (`checkDefReturn`), the sibling of
 * the typed def-mock check.
 */
import { spawnSync } from "node:child_process";
import type { Def, StepDef, TypeRef } from "../../types";
import type { TypeExpr } from "../../prompt-schema";
import { expandType, expandErrorMessage } from "../../type-world";
import {
  canonicalText,
  checkValue,
  parseScriptResult,
  resolveReturnsSchema,
  scriptReturnsLabel,
  type RecordValue,
  type TypeWorld,
} from "./schema";

/**
 * Mock body definition: shell for script mocks, Jaiph steps for workflow/rule
 * mocks. `line` is the source line of the `mock script` / `mock def` step, used
 * to name a typed-returns-check failure (`mock script "x" … at line N: …`).
 */
export type MockBodyDef =
  | { kind: "shell"; body: string; params: string[]; line: number }
  | { kind: "steps"; steps: StepDef[]; params: string[]; line: number };

export type StepResult = {
  status: number;
  /**
   * In-memory stdout copy. Populated for defs (accumulated `log` lines) and
   * mock bodies, but left empty for a leaf `script`/inline-script subprocess:
   * its stdout is streamed straight to `outFile` on disk and never held in a
   * JS string (see the output-handle model — a call result keeps its bytes on
   * disk until a force site slurps them). Read the forced value through
   * `forceValue`, not this field.
   */
  output: string;
  error: string;
  returnValue?: string;
  /**
   * The checked, canonical record a typed script (`script … returns T`) produced
   * from its stdout. Set by `applyScriptReturns` on a status-0 result; the
   * capture site binds it into `scope.records` instead of binding a string, and
   * an `async` handle carries it through resolution. Absent for untyped calls.
   */
  returnRecord?: RecordValue;
  /**
   * True when a `def … : T?` (optional values) returned an absent optional value
   * (`return r.user.name` where the value is absent). The caller binds the
   * capture as absent (into `scope.absent`) so a later `name ?? default` yields
   * the default. Absent (false/undefined) for a present value.
   */
  returnAbsent?: boolean;
  /**
   * The file whose bytes are this result's forced value when `returnValue` is
   * unset — the "output handle" byte source. For a leaf script it is the
   * step's own stdout capture; for a def that did `return <call>()` it is the
   * callee's `valueFile`, propagated up so `stdin wrap() -> sink()` streams the
   * bytes and `const y = wrap()` slurps them. Absent when `returnValue` holds
   * an eager string (def `return "…"`, prompt answer, match value).
   */
  valueFile?: string;
  /**
   * True when the leaf subprocess already streamed its stdout/stderr to
   * `outFile`/`errFile` (via `spawnAndCapture`'s `io`), so `executeManagedStep`
   * must not overwrite those files from the empty in-memory `output`.
   */
  streamed?: boolean;
  /** Set when a catch body executed a `return` statement. */
  recoverReturn?: boolean;
  /**
   * Absolute path of this step's stdout capture (`NNNNNN-*.out` under
   * `JAIPH_RUN_DIR`), stamped by `executeManagedStep`. The sibling `.err`
   * (`errFile`, same seq prefix) holds stderr. Absent on results that never
   * ran as a managed step (e.g. an unresolved run target).
   */
  outFile?: string;
  errFile?: string;
};

/**
 * Execute a steps-kind mock body. Builds a fresh scope rooted at `entryFile`
 * with `params`/`args` bound, then defers to the runtime's step executor.
 */
export type ExecuteStepsBack = (
  params: string[],
  args: string[],
  steps: StepDef[],
) => Promise<StepResult>;

export async function executeMockBodyDef(deps: {
  ref: string;
  mockDef: MockBodyDef;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  executeStepsBack: ExecuteStepsBack;
}): Promise<StepResult> {
  const { mockDef, args, env, cwd, executeStepsBack } = deps;
  if (mockDef.kind === "shell") {
    return executeMockShellBody({ body: mockDef.body, args, params: mockDef.params, env, cwd });
  }
  return executeStepsBack(mockDef.params, args, mockDef.steps);
}

// --- Typed-mock validation (typed-records 8/11) ----------------------------
//
// A mock for a typed target must not drift from the real shape. These reuse the
// single runtime checker in `./schema` (the same functions the live typed-script
// and entry-arg paths use), so a mock fails with the same message a live value
// would, plus the mock's source line.

/**
 * Check a mocked typed script's trimmed stdout against its real declaration's
 * `returns T`, the same strict script-result rule as a live typed script (one
 * JSON value, no extraction). `line` is the `mock script` step's source line;
 * the failure names the mocked target, its return type, and the line, then the
 * JSON path (`mock script "load" returns Config at line 7: changes[2].path
 * expected string, got number`). Called only for a status-0 mock result.
 */
export function checkMockScriptReturns(
  world: TypeWorld,
  script: { name: string; returns?: string; returnsRef?: TypeRef },
  filePath: string,
  line: number,
  text: string,
): { ok: true; value: RecordValue } | { ok: false; error: string } {
  const label = `mock ${scriptReturnsLabel(script)} at line ${line}`;
  const schemaRes = resolveReturnsSchema(script.returns, script.returnsRef, filePath, world);
  if (!schemaRes.ok) return { ok: false, error: `${label}: ${schemaRes.error}` };
  const recordType: TypeExpr = { kind: "record", fields: schemaRes.fields ?? [] };
  const parsed = parseScriptResult(text, recordType, label);
  return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, error: parsed.message };
}

/**
 * Check a mocked typed def's produced value against its real declaration's
 * return type `T` (`def name(…): T`). A live typed def is checked at compile
 * time, but a mock body replaces it, so the value it returns — a built record
 * (`returnRecord`) or a plain string (`returnValue`) — is checked here through
 * the same `checkValue` path. `line` is the `mock def` step's source line; the
 * failure names the target and the line, then the JSON path. Called only for a
 * status-0 mock result; an untyped def is a pass-through.
 */
export function checkMockDefReturn(
  world: TypeWorld,
  def: { name: string; returnType?: TypeExpr },
  filePath: string,
  line: number,
  result: { returnRecord?: RecordValue; returnValue?: string },
): { ok: true } | { ok: false; error: string } {
  if (def.returnType === undefined) return { ok: true };
  const label = `mock def "${def.name}" at line ${line}`;
  const expanded = expandType(def.returnType, filePath, world);
  if (!expanded.ok) {
    const name = def.returnType.kind === "type_ref" ? def.returnType.name : "the declared type";
    return { ok: false, error: `${label}: ${expandErrorMessage(expanded.error, name)}` };
  }
  const value: unknown = result.returnRecord !== undefined ? result.returnRecord : (result.returnValue ?? "");
  const checked = checkValue(value, expanded.type, "script");
  return checked.ok ? { ok: true } : { ok: false, error: `${label}: ${checked.message}` };
}

/**
 * Run a mocked `script` body, then — for a typed script (`returns T`) — strictly
 * check its trimmed stdout against `T`. On success the checked record rides on
 * `returnRecord` for the capture site, exactly as a live typed script does; a
 * mismatch fails the step (`executeManagedStep` writes `error` to the step's
 * `.err` capture). An untyped script is a pass-through.
 */
export async function dispatchTypedScriptMock(
  world: TypeWorld,
  script: { name: string; returns?: string; returnsRef?: TypeRef },
  filePath: string,
  line: number,
  run: () => Promise<StepResult>,
): Promise<StepResult> {
  const r = await run();
  if (r.status !== 0 || (script.returns === undefined && script.returnsRef === undefined)) return r;
  const checked = checkMockScriptReturns(world, script, filePath, line, r.output);
  return checked.ok ? { ...r, returnRecord: checked.value } : { ...r, status: 1, error: checked.error };
}

/**
 * Run a mocked `def` body, then — for a typed def (`: T`) — check the value it
 * produced against `T`. A mismatch fails the step; an untyped def is a
 * pass-through.
 */
export async function dispatchTypedDefMock(
  world: TypeWorld,
  def: { name: string; returnType?: TypeExpr },
  filePath: string,
  line: number,
  run: () => Promise<StepResult>,
): Promise<StepResult> {
  const r = await run();
  if (r.status !== 0 || def.returnType === undefined) return r;
  const checked = checkMockDefReturn(world, def, filePath, line, r);
  return checked.ok ? r : { ...r, status: 1, error: checked.error };
}

export function executeMockShellBody(deps: {
  body: string;
  args: string[];
  params: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}): StepResult {
  const { body, args, params, env, cwd } = deps;
  const childEnv = { ...env };
  params.forEach((name, i) => {
    if (i < args.length) childEnv[name] = args[i];
  });
  const r = spawnSync("bash", ["-c", `set -euo pipefail\n${body}`, "mock", ...args], {
    encoding: "utf8",
    cwd,
    env: childEnv,
  });
  const status = r.status ?? 1;
  const output = r.stdout ?? "";
  return {
    status,
    output,
    error: r.stderr ?? "",
    ...(status === 0 ? { returnValue: output.trim() } : {}),
  };
}

// ── Live typed-def return check ─────────────────────────────────────────────
// The compiler checks every `return` of a `def name(…): T` statically; this is
// the runtime backstop so a value of the wrong JSON type (a string where `T`
// says `boolean` / `number`) fails the def instead of reaching the caller. A
// scalar-typed return is text on the wire and is not checked here; neither is an
// absent `: T?` return.

/**
 * A scalar the runtime holds as text (a `number` / `boolean` parameter, loop
 * variable, or call result bound by name) reads back as its JSON value where `T`
 * declares that scalar: `"3"` → `3`, `"true"` → `true`. Only the exact canonical
 * text converts, so any other string stays a string and fails the check.
 */
function textScalarsToJson(v: RecordValue, type: TypeExpr): RecordValue {
  if (typeof v === "string" && type.kind === "scalar") {
    if (type.type === "boolean" && (v === "true" || v === "false")) return v === "true";
    if (type.type === "number" && v.trim() !== "" && String(Number(v)) === v) return Number(v);
    return v;
  }
  if (Array.isArray(v) && type.kind === "array") return v.map((el) => textScalarsToJson(el, type.element));
  if (v !== null && typeof v === "object" && !Array.isArray(v) && type.kind === "record") {
    const out: { [key: string]: RecordValue } = {};
    for (const key of Object.keys(v)) {
      const field = type.fields.find((f) => f.name === key);
      const value = field ? textScalarsToJson(v[key]!, field.type) : v[key]!;
      Object.defineProperty(out, key, { value, writable: true, enumerable: true, configurable: true });
    }
    return out;
  }
  return v;
}

/**
 * Check a completed typed def's `returnRecord` against its declared type. On a
 * match the record (with text-held scalars read as JSON) rides on; a mismatch
 * fails the def naming the field: `def "copy" returns C: ok expected boolean, got string`.
 */
export function checkDefReturn(world: TypeWorld, def: Def, filePath: string, r: StepResult): StepResult {
  if (r.status !== 0 || def.returnType === undefined || r.returnRecord === undefined) return r;
  const expanded = expandType(def.returnType, filePath, world);
  // An unresolvable type is a compile-time error; an unchecked `--raw` run passes through.
  if (!expanded.ok) return r;
  const value = textScalarsToJson(r.returnRecord, expanded.type);
  const checked = checkValue(value, expanded.type, "script");
  if (checked.ok) {
    // A converted text scalar changes the canonical JSON the return value carries.
    const text = canonicalText(value);
    return text === canonicalText(r.returnRecord) ? r : { ...r, returnRecord: value, returnValue: text };
  }
  const typeName = def.returnType.kind === "type_ref" ? def.returnType.name : "its declared type";
  return { ...r, status: 1, error: `def "${def.name}" returns ${typeName}: ${checked.message}` };
}
