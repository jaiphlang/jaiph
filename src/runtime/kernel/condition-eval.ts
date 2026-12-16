// `if` / comprehension-filter condition evaluation (`&&` / `||` short-circuit,
// `!( … )`, calls run through the interpreter's `CondHost`) and its numeric /
// string / boolean / regex comparison, the `match` arm predicate, and the suffix (`.join(sep)` / `.length` / bare) of a `${[ … ]}` comprehension
// interpolation. Split out of `node-workflow-runtime.ts` (analyzability line cap);
// these are pure given a subject-value resolver, so the runtime passes a closure.

import type { CoalesceDefault, CondCall, CondCompare, CondOperand, CondOperator, Condition, MatchPatternDef } from "../../types";
import type { ParsedStringComprehension } from "../../parser";
import { canonicalText, type RecordValue } from "./schema";
import type { StepResult } from "./runtime-mock";
import type { FieldResult } from "./build-literal";

/**
 * Evaluate an `if` / comprehension-filter comparison against a resolved subject
 * `value`. For a numeric operand (a literal or a resolved `number_ref`) the sides
 * are compared as JSON numbers (IEEE doubles), so `1.0 == 1` holds; `rhs` is that
 * resolved right-hand number. String / boolean `==` / `!=` compare canonical text;
 * regex `=~` / `!~` tests the pattern.
 */
export function conditionMet(operator: CondOperator, operand: CondOperand, value: string, rhs?: number): boolean {
  if (operand.kind === "string_literal") {
    if (operator === "==") return value === operand.value;
    if (operator === "!=") return value !== operand.value;
    return false;
  }
  if (operand.kind === "boolean") {
    // A `boolean` subject's canonical text is `true` / `false`.
    if (operator === "==") return value === String(operand.value);
    if (operator === "!=") return value !== String(operand.value);
    return false;
  }
  if (operand.kind === "regex") {
    if (operator === "=~") return new RegExp(operand.source).test(value);
    if (operator === "!~") return !new RegExp(operand.source).test(value);
    return false;
  }
  const l = Number(value);
  const r = rhs ?? NaN;
  if (operator === "==") return l === r;
  if (operator === "!=") return l !== r;
  if (operator === "<") return l < r;
  if (operator === "<=") return l <= r;
  if (operator === ">") return l > r;
  if (operator === ">=") return l >= r;
  return false;
}

/** Match-arm pattern predicate; alternation matches if any alternand matches (OR). */
export function patternMatches(pattern: MatchPatternDef, subject: string): boolean {
  if (pattern.kind === "wildcard") return true;
  if (pattern.kind === "string_literal") return subject === pattern.value;
  if (pattern.kind === "boolean") return subject === String(pattern.value);
  if (pattern.kind === "regex") return new RegExp(pattern.source).test(subject);
  return pattern.patterns.some((p) => patternMatches(p, subject));
}

type Fail = { ok: false; result: StepResult };
type Value = { ok: true; value: string } | Fail;

/**
 * The run-time side of a condition, bound to one scope by the interpreter:
 * `subject` reads a name / field-path subject (or its `??` coalesce), `ref` a
 * `number_ref` operand, `call` runs a def / script call as a step (its forced
 * value, `absent` for a `: T?` def that returned nothing), and `coalesceDefault`
 * evaluates a `??` default.
 */
export interface CondHost {
  subject(c: CondCompare): Promise<Value>;
  ref(path: string): Promise<Value>;
  call(call: CondCall): Promise<{ ok: true; value: string; absent: boolean } | Fail>;
  coalesceDefault(d: CoalesceDefault): Promise<Value>;
}

/**
 * Whether an `if` / filter condition holds. `&&` / `||` evaluate left to right
 * and short-circuit: the right side (and any call in it) does not run once the
 * left side decides. A failing call or subject read fails the condition.
 */
export async function evalCondition(cond: Condition, host: CondHost): Promise<{ ok: true; met: boolean } | Fail> {
  if (!("kind" in cond)) return evalCompare(cond, host);
  if (cond.kind === "and" || cond.kind === "or") {
    const left = await evalCondition(cond.left, host);
    if (!left.ok || left.met === (cond.kind === "or")) return left;
    return evalCondition(cond.right, host);
  }
  const inner = await evalCondition(cond.cond, host);
  if (!inner.ok || cond.kind === "group") return inner;
  return { ok: true, met: !inner.met };
}

/**
 * Run a comprehension element after its call-bearing `filter` (inside the
 * element's `[i]` node, so the filter's calls are that node's children): a false
 * filter yields an absent (dropped) element, a failing one the element's failure.
 */
export async function whenFilterHolds(
  filter: Condition | undefined,
  host: CondHost,
  run: () => Promise<FieldResult>,
): Promise<FieldResult> {
  if (filter) {
    const keep = await evalCondition(filter, host);
    if (!keep.ok) return { ok: false, result: keep.result, output: "" };
    if (!keep.met) return { ok: true, absent: true, output: "" };
  }
  return run();
}

/** True when a condition calls a def / script anywhere (so evaluating it runs steps). */
export function conditionHasCall(cond: Condition): boolean {
  if (!("kind" in cond)) return cond.call !== undefined || cond.operand.kind === "number_call";
  if (cond.kind === "and" || cond.kind === "or") return conditionHasCall(cond.left) || conditionHasCall(cond.right);
  return conditionHasCall(cond.cond);
}

/**
 * One comparison: resolve the subject (a call runs first; an absent `T?` result
 * takes its `??` default), then the right side (a `number_ref` / `number_call` is
 * resolved to a JSON number), then compare.
 */
async function evalCompare(c: CondCompare, host: CondHost): Promise<{ ok: true; met: boolean } | Fail> {
  let subject: Value;
  if (c.call) {
    const r = await host.call(c.call);
    subject = r.ok && r.absent && c.coalesce ? await host.coalesceDefault(c.coalesce.default) : r;
  } else {
    subject = await host.subject(c);
  }
  if (!subject.ok) return subject;
  let rhs: number | undefined;
  if (c.operand.kind === "number_ref" || c.operand.kind === "number_call") {
    const r = c.operand.kind === "number_ref" ? await host.ref(c.operand.path) : await host.call(c.operand.call);
    if (!r.ok) return r;
    rhs = Number(r.value);
  } else if (c.operand.kind === "number") {
    rhs = Number(c.operand.raw);
  }
  return { ok: true, met: conditionMet(c.operator, c.operand, subject.value, rhs) };
}

/**
 * Apply a `${[ … ]}` comprehension's suffix to its evaluated array: `.length` is the
 * element count, `.join(sep)` joins the canonical element texts (a name separator is
 * resolved through `resolveName`), and no suffix prints the canonical JSON (`bareJson`).
 */
export function comprehensionResultText(
  suffix: ParsedStringComprehension["suffix"],
  arr: RecordValue[],
  bareJson: string,
  resolveName: (name: string) => string,
): string {
  if (suffix.kind === "length") return String(arr.length);
  if (suffix.kind === "join") {
    const sep = suffix.sepIsName ? resolveName(suffix.sep) : suffix.sep;
    return arr.map((e) => canonicalText(e)).join(sep);
  }
  return bareJson;
}
