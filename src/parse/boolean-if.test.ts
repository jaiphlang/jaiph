// Parser behaviour for `true` / `false` in conditions: the right side of `==` /
// `!=` in `if`, `else if` and a comprehension filter, `true` / `false` match arms,
// the bare `if r.ok {` hint, and the operator pairing (`<` / `=~` reject a boolean).
// Subject typing is the validator's job (validate-boolean-if.test.ts).

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { CondCompare, Expr, StepDef } from "../types";

function steps(body: string[]): StepDef[] {
  const src = ["export def main(r, xs) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
  return parsejaiph(src, "test.jh").defs[0]!.steps;
}

function parseErr(body: string[]): string | null {
  try {
    steps(body);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The single comparison of an `if` step. */
function ifCompare(s: StepDef): CondCompare {
  assert.equal(s.type, "if");
  return (s as Extract<StepDef, { type: "if" }>).cond as CondCompare;
}

function constValue(body: string[]): Expr {
  const s = steps(body)[0]!;
  assert.equal(s.type, "const");
  return (s as Extract<StepDef, { type: "const" }>).value;
}

test("`if r.ok == true` parses a boolean operand", () => {
  const s = ifCompare(steps(["if r.ok == true {", '  log "x"', "}"])[0]!);
  assert.equal(s.subject, "r.ok");
  assert.equal(s.operator, "==");
  assert.deepEqual(s.operand, { kind: "boolean", value: true });
});

test("`if r.ok != false` parses a boolean operand", () => {
  const s = ifCompare(steps(["if r.ok != false {", '  log "x"', "}"])[0]!);
  assert.equal(s.operator, "!=");
  assert.deepEqual(s.operand, { kind: "boolean", value: false });
});

test("`else if r.ok == false` parses a boolean operand", () => {
  const s = steps(['if r.id == "a" {', '  log "a"', "} else if r.ok == false {", '  log "b"', "}"])[0] as Extract<
    StepDef,
    { type: "if" }
  >;
  const nested = s.elseBody![0] as Extract<StepDef, { type: "if" }>;
  assert.deepEqual(ifCompare(nested).operand, { kind: "boolean", value: false });
});

test("`if r.ok ?? false == true` keeps the coalesce subject", () => {
  const s = ifCompare(steps(["if r.ok ?? false == true {", '  log "x"', "}"])[0]!);
  assert.equal(s.coalesce?.source, "r.ok");
  assert.deepEqual(s.operand, { kind: "boolean", value: true });
});

test("a comprehension filter accepts `== true`", () => {
  const v = constValue(["const ids = [x.id for x in xs if x.ok == true]"]);
  assert.equal(v.kind, "comprehension");
  const c = v as Extract<Expr, { kind: "comprehension" }>;
  assert.deepEqual(c.filter, { subject: "x.ok", operator: "==", operand: { kind: "boolean", value: true } });
});

test("a comprehension filter accepts `!= false`", () => {
  const c = constValue(["const ids = [x.id for x in xs if x.ok != false]"]) as Extract<Expr, { kind: "comprehension" }>;
  assert.deepEqual((c.filter as CondCompare).operand, { kind: "boolean", value: false });
});

test("match takes `true` / `false` arm patterns", () => {
  const v = constValue(['const m = match r.ok { true => "T", false => "F", _ => "?" }']);
  assert.equal(v.kind, "match");
  const arms = (v as Extract<Expr, { kind: "match" }>).match.arms;
  assert.deepEqual(arms[0]!.pattern, { kind: "boolean", value: true });
  assert.deepEqual(arms[1]!.pattern, { kind: "boolean", value: false });
});

test("a multiline match takes `true` / `false` arms", () => {
  const v = constValue(["const m = match r.ok {", '  true => "T"', '  false => "F"', '  _ => "?"', "}"]);
  const arms = (v as Extract<Expr, { kind: "match" }>).match.arms;
  assert.deepEqual(arms[0]!.pattern, { kind: "boolean", value: true });
  assert.deepEqual(arms[1]!.pattern, { kind: "boolean", value: false });
});

test("a bare `if r.ok {` suggests `== true`", () => {
  const msg = parseErr(["if r.ok {", '  log "x"', "}"]);
  assert.match(msg ?? "", /E_PARSE if needs a comparison: if r\.ok == true \{ … \}/);
});

test("`<` with `true` is E_PARSE", () => {
  assert.match(parseErr(["if r.ok < true {", '  log "x"', "}"]) ?? "", /operator "<" requires a number operand .*not a boolean/);
});

test("`=~` with `false` is E_PARSE", () => {
  assert.match(parseErr(["if r.ok =~ false {", '  log "x"', "}"]) ?? "", /operator "=~" requires a regex operand .*not a boolean/);
});

test("a path starting with `true` is not a boolean literal", () => {
  assert.match(parseErr(["if r.ok == true.x {", '  log "x"', "}"]) ?? "", /E_PARSE/);
});

test("a mock prompt arm rejects `true` / `false` patterns", () => {
  const src = ['test "t" {', '  mock prompt { true => "x", _ => "y" }', "}"].join("\n");
  assert.throws(() => parsejaiph(src, "t.test.jh"), /mock prompt arm pattern must be a string literal/);
});
