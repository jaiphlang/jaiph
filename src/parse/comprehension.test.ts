// Parser behaviour for list comprehensions `[ <element> for x in xs [ if … ] ]`:
// every grammar form, the positions they are allowed in, `async` on an element,
// and the rejected shapes (`async` on a non-call, `catch` on the step).

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { CondCompare, Expr, StepDef } from "../types";

function firstStep(body: string[]): StepDef {
  const src = ["export def main(r, files) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
  return parsejaiph(src, "test.jh").defs[0]!.steps[0]!;
}

function constValue(body: string[]): Expr {
  const step = firstStep(body);
  assert.equal(step.type, "const");
  return (step as Extract<StepDef, { type: "const" }>).value;
}

function parseErr(lines: string[]): { code?: string; message: string } | null {
  const src = ["export def main(r, files) {", ...lines.map((l) => `  ${l}`), "}"].join("\n");
  try {
    parsejaiph(src, "test.jh");
    return null;
  } catch (e) {
    const err = e as { code?: string; message: string };
    return { code: err.code, message: err.message };
  }
}

function comp(body: string[]): Extract<Expr, { kind: "comprehension" }> {
  const v = constValue(body);
  assert.equal(v.kind, "comprehension");
  return v as Extract<Expr, { kind: "comprehension" }>;
}

test("field-path element: [f.name for f in r.files]", () => {
  const c = comp(["const names = [f.name for f in r.files]"]);
  assert.equal(c.iterVar, "f");
  assert.equal(c.sourceVar, "r.files");
  assert.deepEqual(c.element, { kind: "literal", raw: "f.name" });
  assert.equal(c.filter, undefined);
  assert.equal(c.coalesce, undefined);
});

test("call element: [review(f) for f in r.files]", () => {
  const c = comp(["const reviews = [review(f) for f in r.files]"]);
  assert.equal(c.element.kind, "call");
  assert.equal((c.element as Extract<Expr, { kind: "call" }>).async ?? false, false);
});

test("async call element: [async review(f) for f in r.files]", () => {
  const c = comp(["const fast = [async review(f) for f in r.files]"]);
  assert.equal(c.element.kind, "call");
  assert.equal((c.element as Extract<Expr, { kind: "call" }>).async, true);
});

test("async named-prompt element: [async prompt analyze(f) for f in r.files]", () => {
  const c = comp(["const outs = [async prompt analyze(f) for f in r.files]"]);
  assert.equal(c.element.kind, "prompt");
  const p = c.element as Extract<Expr, { kind: "prompt" }>;
  assert.equal(p.async, true);
  assert.equal(p.name, "analyze");
});

test("record-literal element: [{ path: f.path, name: f.name } for f in r.files]", () => {
  const c = comp(["const rows = [{ path: f.path, name: f.name } for f in r.files]"]);
  assert.equal(c.element.kind, "record_lit");
});

test("coalesce element: [f.owner ?? \"-\" for f in files]", () => {
  const c = comp(['const owners = [f.owner ?? "-" for f in files]']);
  assert.equal(c.element.kind, "coalesce");
});

test("filter: [f.path for f in r.files if f.kind == \"src\"]", () => {
  const c = comp(['const src = [f.path for f in r.files if f.kind == "src"]']);
  assert.deepEqual(c.filter, {
    subject: "f.kind",
    operator: "==",
    operand: { kind: "string_literal", value: "src" },
  });
});

test("regex filter: [f.path for f in r.files if f.path =~ /\\.ts$/]", () => {
  const c = comp(['const ts = [f.path for f in r.files if f.path =~ /\\.ts$/]']);
  assert.equal((c.filter as CondCompare).operator, "=~");
  assert.deepEqual((c.filter as CondCompare).operand, { kind: "regex", source: "\\.ts$" });
});

test("coalesced source: [f.name for f in r.files ?? []]", () => {
  const c = comp(["const names = [f.name for f in r.files ?? []]"]);
  assert.equal(c.coalesce?.source, "r.files");
  assert.equal(c.coalesce?.default.kind, "data_lit");
});

test("allowed in return position", () => {
  const step = firstStep(["return [f.name for f in r.files]"]);
  assert.equal(step.type, "return");
  assert.equal((step as Extract<StepDef, { type: "return" }>).value.kind, "comprehension");
});

test("allowed as a call argument (data element)", () => {
  const step = firstStep(["show([f.name for f in r.files])"]);
  const body = (step as Extract<StepDef, { type: "exec" }>).body as Extract<Expr, { kind: "call" }>;
  const arg = body.args![0]!;
  assert.equal(arg.kind, "record_lit");
  assert.equal((arg as { kind: "record_lit"; value: Expr }).value.kind, "comprehension");
});

test("allowed as a record-literal field", () => {
  const v = constValue(["const r2 = { names: [f.name for f in r.files] }"]);
  const field = (v as Extract<Expr, { kind: "record_lit" }>).fields[0]!;
  assert.equal(field.value.kind, "comprehension");
});

test("allowed as a send payload (data element)", () => {
  const step = firstStep(["send [f.name for f in r.files] -> ch"]);
  assert.equal((step as Extract<StepDef, { type: "send" }>).value.kind, "comprehension");
});

test("async on a non-call element is E_PARSE", () => {
  const err = parseErr(["const x = [async f.name for f in r.files]"]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /async must be followed by a call/);
});

test("catch on a comprehension step is E_PARSE", () => {
  const err = parseErr(["const x = [review(f) for f in r.files] catch (e) { log e }"]);
  assert.equal(err?.code, "E_PARSE");
});
