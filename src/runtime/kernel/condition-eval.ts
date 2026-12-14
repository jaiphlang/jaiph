// Numeric / string / boolean / regex comparison for `if` and comprehension-filter
// conditions, the `match` arm predicate, and the suffix (`.join(sep)` / `.length` / bare) of a `${[ … ]}` comprehension
// interpolation. Split out of `node-workflow-runtime.ts` (analyzability line cap);
// these are pure given a subject-value resolver, so the runtime passes a closure.

import type { CondOperand, CondOperator, MatchPatternDef } from "../../types";
import type { ParsedStringComprehension } from "../../parser";
import { canonicalText, type RecordValue } from "./schema";
import type { StepResult } from "./runtime-mock";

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

type SubjectResolve = (path: string) => Promise<{ ok: true; value: string } | { ok: false; result: StepResult }>;

/**
 * Whether an `if` / filter condition holds. A `number_ref` operand is resolved to its
 * canonical value (then to a JSON number) through `resolveRef` before the comparison;
 * a numeric literal carries its own value; string / regex operands need no right value.
 */
export async function conditionHolds(
  operator: CondOperator,
  operand: CondOperand,
  value: string,
  resolveRef: SubjectResolve,
): Promise<{ ok: true; met: boolean } | { ok: false; result: StepResult }> {
  if (operand.kind === "number_ref") {
    const r = await resolveRef(operand.path);
    if (!r.ok) return { ok: false, result: r.result };
    return { ok: true, met: conditionMet(operator, operand, value, Number(r.value)) };
  }
  const rhs = operand.kind === "number" ? Number(operand.raw) : undefined;
  return { ok: true, met: conditionMet(operator, operand, value, rhs) };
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
