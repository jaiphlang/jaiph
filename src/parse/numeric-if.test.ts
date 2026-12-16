// Parser behaviour for numeric comparisons in `if` / comprehension-filter
// conditions: the operators `< <= > >=` (plus `==` / `!=` with a number), numeric
// literals (integer / decimal / negative), a number name / field path on the right,
// `??` on the left, and a comprehension filter. Arithmetic is rejected.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { CondCompare, CondOperand, Expr, StepDef } from "../types";

/** The single comparison of the first step, an `if`. */
function firstIf(body: string[]): CondCompare {
  const src = ["export def main(r, limit) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
  const step = parsejaiph(src, "test.jh").defs[0]!.steps[0]!;
  assert.equal(step.type, "if");
  return (step as Extract<StepDef, { type: "if" }>).cond as CondCompare;
}

function parseErr(lines: string[]): { message: string } | null {
  const src = ["export def main(r, limit) {", ...lines.map((l) => `  ${l}`), "}"].join("\n");
  try {
    parsejaiph(src, "test.jh");
    return null;
  } catch (e) {
    return { message: (e as Error).message };
  }
}

const OPERATORS = ["<", "<=", ">", ">="] as const;

for (const op of OPERATORS) {
  test(`operator ${op} parses with a number literal`, () => {
    const s = firstIf([`if r.score ${op} 7 {`, "  log \"x\"", "}"]);
    assert.equal(s.operator, op);
    assert.deepEqual(s.operand, { kind: "number", raw: "7" } satisfies CondOperand);
  });
}

test("decimal literal operand", () => {
  const s = firstIf(["if r.score < 0.5 {", "  log \"x\"", "}"]);
  assert.deepEqual(s.operand, { kind: "number", raw: "0.5" });
});

test("negative literal operand", () => {
  const s = firstIf(["if r.score >= -1 {", "  log \"x\"", "}"]);
  assert.deepEqual(s.operand, { kind: "number", raw: "-1" });
});

test("a number name on the right is a number_ref operand", () => {
  const s = firstIf(["if r.score < limit {", "  log \"x\"", "}"]);
  assert.deepEqual(s.operand, { kind: "number_ref", path: "limit" });
});

test("a number field path on the right is a number_ref operand", () => {
  const s = firstIf(["if r.a < r.b {", "  log \"x\"", "}"]);
  assert.deepEqual(s.operand, { kind: "number_ref", path: "r.b" });
});

test("`??` on the left coalesces the subject, `??` binds tighter than the comparison", () => {
  const s = firstIf(["if r.score ?? 0 < 7 {", "  log \"x\"", "}"]);
  assert.equal(s.subject, "r.score");
  assert.equal(s.coalesce?.source, "r.score");
  assert.deepEqual(s.operand, { kind: "number", raw: "7" });
});

test("`==` with a number literal keeps a number operand (equality on numbers)", () => {
  const s = firstIf(["if r.count == 0 {", "  log \"x\"", "}"]);
  assert.equal(s.operator, "==");
  assert.deepEqual(s.operand, { kind: "number", raw: "0" });
});

test("`==` with a bare name is still rejected (string == is unchanged)", () => {
  const err = parseErr(["if a == b {", "  log \"x\"", "}"]);
  assert.ok(err, "expected a parse error");
  assert.match(err!.message, /right side must be a string, regex, number, true or false literal/);
});

test("ordering with a string operand is E_PARSE", () => {
  const err = parseErr(['if r.score < "hi" {', "  log \"x\"", "}"]);
  assert.ok(err);
  assert.match(err!.message, /operator "<" requires a number operand/);
});

test("arithmetic in a condition is E_PARSE", () => {
  const err = parseErr(["if r.a + r.b > 3 {", "  log \"x\"", "}"]);
  assert.ok(err);
  assert.match(err!.message, /arithmetic is not supported; compute it in a script/);
});

test("a comprehension filter accepts a numeric comparison", () => {
  const src = [
    "export def main(r) {",
    "  const big = [i.note for i in r.issues if i.severity >= 3]",
    "}",
  ].join("\n");
  const step = parsejaiph(src, "test.jh").defs[0]!.steps[0]! as Extract<StepDef, { type: "const" }>;
  const value = step.value as Extract<Expr, { kind: "comprehension" }>;
  assert.equal(value.kind, "comprehension");
  assert.equal((value.filter as CondCompare).operator, ">=");
  assert.deepEqual((value.filter as CondCompare).operand, { kind: "number", raw: "3" });
});
