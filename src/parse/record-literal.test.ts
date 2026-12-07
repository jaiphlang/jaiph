// Parser behaviour for record / array literals (typed-records 5/11): the
// positions they are allowed in, every field-value form, multi-line layout with
// trailing separators, the `{` boundary against blocks / interpolation, and the
// rejected positions (producing values in a call argument / send payload,
// `catch` / `recover` on a literal step).

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { Expr, StepDef } from "../types";

function firstStep(body: string[]): StepDef {
  const src = ["export def main(file, x) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
  return parsejaiph(src, "test.jh").defs[0]!.steps[0]!;
}

/** Parse `lines` (inside `main`) and return the thrown parse error, or null. */
function parseErr(lines: string[]): { code?: string; line?: number; col?: number; message: string } | null {
  const src = ["export def main(file, x) {", ...lines.map((l) => `  ${l}`), "}"].join("\n");
  try {
    parsejaiph(src, "test.jh");
    return null;
  } catch (e) {
    const err = e as { code?: string; line?: number; col?: number; message: string };
    return { code: err.code, line: err.line, col: err.col, message: err.message };
  }
}

function constValue(body: string[]): Expr {
  const step = firstStep(body);
  assert.equal(step.type, "const");
  return (step as Extract<StepDef, { type: "const" }>).value;
}

// --- Positions -------------------------------------------------------------

test("const right-hand side accepts a record literal", () => {
  const v = constValue(['const r = { a: "x", b: 1 }']);
  assert.equal(v.kind, "record_lit");
});

test("const right-hand side accepts an array literal", () => {
  const v = constValue(["const xs = [1, 2, 3]"]);
  assert.equal(v.kind, "array_lit");
});

test("return value accepts a record literal", () => {
  const step = firstStep(['return { a: "x" }']);
  assert.equal(step.type, "return");
  assert.equal((step as Extract<StepDef, { type: "return" }>).value.kind, "record_lit");
});

test("call argument accepts a data record literal", () => {
  const v = constValue(['const r = save({ a: "x", b: [1, 2] })']);
  assert.equal(v.kind, "call");
});

test("call argument rejects a producing field (E_PARSE with the bind hint)", () => {
  const err = parseErr(["save({ a: mk() })"]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /bind the call to a const first; calls cannot be nested inside call arguments/);
});

test("send payload accepts a data record literal", () => {
  const src = ["channel out", "export def main() {", '  send { a: "x" } -> out', "}"].join("\n");
  const step = parsejaiph(src, "test.jh").defs[0]!.steps[0]!;
  assert.equal(step.type, "send");
  assert.equal((step as Extract<StepDef, { type: "send" }>).value.kind, "record_lit");
});

test("send payload rejects a producing field (E_PARSE)", () => {
  const src = ["channel out", "export def main() {", "  send { a: mk() } -> out", "}"].join("\n");
  try {
    parsejaiph(src, "test.jh");
    assert.fail("expected E_PARSE");
  } catch (e) {
    const err = e as { code?: string; message: string };
    assert.equal(err.code, "E_PARSE");
    assert.match(err.message, /bind the call to a const first/);
  }
});

// --- Field-value forms -----------------------------------------------------

test("data field forms: string, number, boolean, bare ref, dotted ref, nested", () => {
  const v = constValue([
    'const r = { s: "approve", n: 1, b: true, ref: file, dotted: file.a.b, nest: { x: 1 }, arr: [1] }',
  ]);
  assert.equal(v.kind, "record_lit");
  if (v.kind !== "record_lit") return;
  const byName = Object.fromEntries(v.fields.map((f) => [f.name, f.value]));
  assert.deepEqual(byName.s, { kind: "literal", raw: '"approve"' });
  assert.deepEqual(byName.n, { kind: "literal", raw: "1" });
  assert.deepEqual(byName.b, { kind: "literal", raw: "true" });
  assert.deepEqual(byName.ref, { kind: "literal", raw: "file" });
  assert.deepEqual(byName.dotted, { kind: "literal", raw: "file.a.b" });
  assert.equal(byName.nest!.kind, "record_lit");
  assert.equal(byName.arr!.kind, "array_lit");
});

test("producing field forms: call, inline script, prompt, match (in a const literal)", () => {
  const v = constValue([
    "const r = {",
    "  c: save(file),",
    "  s: 'echo hi'(),",
    '  p: prompt "hello" returns "{ ok: string }",',
    "  m: match x {",
    '    "a" => "A"',
    "    _ => \"B\"",
    "  }",
    "}",
  ]);
  assert.equal(v.kind, "record_lit");
  if (v.kind !== "record_lit") return;
  const byName = Object.fromEntries(v.fields.map((f) => [f.name, f.value.kind]));
  assert.equal(byName.c, "call");
  assert.equal(byName.s, "inline_script");
  assert.equal(byName.p, "prompt");
  assert.equal(byName.m, "match");
});

test("async on a call field parses as an async call (typed-records follow-up)", () => {
  const v = constValue(["const r = { a: async save(file) }"]);
  assert.equal(v.kind, "record_lit");
  if (v.kind !== "record_lit") return;
  const a = v.fields[0]!.value;
  assert.equal(a.kind, "call");
  assert.equal((a as Extract<Expr, { kind: "call" }>).async, true);
  assert.equal((a as Extract<Expr, { kind: "call" }>).callee.value, "save");
});

test("async on a non-call field is E_PARSE at the async column", () => {
  const err = parseErr(['const r = { a: async "nope" }']);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /async must be followed by a call in a record literal field/);
  // `async` begins at column 18 of `  const r = { a: async "nope" }`.
  assert.equal(err?.col, 18);
});

test("async field in a data-only call argument is rejected (bind-first)", () => {
  const err = parseErr(["save({ a: async mk() })"]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /bind the call to a const first; calls cannot be nested inside call arguments/);
});

// --- Multi-line and separators --------------------------------------------

test("multi-line record with newline separators and a trailing comma", () => {
  const v = constValue([
    "const r = {",
    '  a: "x",',
    "  b: 2",
    "  c: 3,",
    "}",
  ]);
  assert.equal(v.kind, "record_lit");
  assert.equal(v.kind === "record_lit" ? v.fields.length : 0, 3);
});

test("array literal with trailing comma", () => {
  const v = constValue(["const xs = [1, 2, 3,]"]);
  assert.equal(v.kind, "array_lit");
  assert.equal(v.kind === "array_lit" ? v.elements.length : 0, 3);
});

// --- `{` boundary cases ----------------------------------------------------

test("a triple-quoted string field is not confused with the literal braces", () => {
  const v = constValue([
    "const r = {",
    '  body: """',
    "  line one",
    "  line two",
    '  """',
    "}",
  ]);
  assert.equal(v.kind, "record_lit");
});

test("interpolation braces inside a string field do not close the literal", () => {
  const v = constValue(['const r = { greeting: "hi ${file}", n: 1 }']);
  assert.equal(v.kind, "record_lit");
  assert.equal(v.kind === "record_lit" ? v.fields.length : 0, 2);
});

test("a bare `{` as a statement is not a record literal (not a statement)", () => {
  const err = parseErr(['{ a: "x" }']);
  assert.equal(err?.code, "E_PARSE");
});

// --- `??` coalesce in literal values ---------------------------------------

/** The first field value of a `const` record literal. */
function firstFieldValue(body: string[]): Expr {
  const v = constValue(body);
  assert.equal(v.kind, "record_lit");
  return (v as Extract<Expr, { kind: "record_lit" }>).fields[0]!.value;
}

test("`??` as a record-literal field value is a coalesce", () => {
  const value = firstFieldValue(['const r = { o: file.owner ?? "-" }']);
  assert.equal(value.kind, "coalesce");
  const c = (value as Extract<Expr, { kind: "coalesce" }>).coalesce;
  assert.equal(c.source, "file.owner");
  assert.deepEqual(c.default, { kind: "literal", raw: '"-"' });
});

test("`??` as an array-literal element is a coalesce", () => {
  const v = constValue(['const r = [file.owner ?? "-"]']);
  assert.equal(v.kind, "array_lit");
  const el = (v as Extract<Expr, { kind: "array_lit" }>).elements[0]!;
  assert.equal(el.kind, "coalesce");
});

test("`??` nested in a record-literal field at depth", () => {
  const value = firstFieldValue(['const r = { meta: { o: file.owner ?? "-" } }']);
  assert.equal(value.kind, "record_lit");
  const inner = (value as Extract<Expr, { kind: "record_lit" }>).fields[0]!.value;
  assert.equal(inner.kind, "coalesce");
});

test("`??` as a field inside a comprehension's record element", () => {
  const v = constValue(['const rows = [{ p: f.p, o: f.owner ?? "-" } for f in files]']);
  assert.equal(v.kind, "comprehension");
  const el = (v as Extract<Expr, { kind: "comprehension" }>).element;
  assert.equal(el.kind, "record_lit");
  const o = (el as Extract<Expr, { kind: "record_lit" }>).fields[1]!.value;
  assert.equal(o.kind, "coalesce");
});

test("a record / array literal default round-trips as a coalesce", () => {
  const value = firstFieldValue(["const r = { m: file.meta ?? { x: 1 } }"]);
  assert.equal(value.kind, "coalesce");
  assert.equal((value as Extract<Expr, { kind: "coalesce" }>).coalesce.default.kind, "data_lit");
});

test("`??` in a record field passed as a call argument is a coalesce", () => {
  const step = firstStep(['save({ o: file.owner ?? "-" })']);
  assert.equal(step.type, "exec");
  const arg = (step as Extract<StepDef, { type: "exec" }>).body;
  assert.equal(arg.kind, "call");
  const recArg = (arg as Extract<Expr, { kind: "call" }>).args![0]!;
  assert.equal(recArg.kind, "record_lit");
  const field = ((recArg as Extract<typeof recArg, { kind: "record_lit" }>).value as Extract<Expr, { kind: "record_lit" }>).fields[0]!;
  assert.equal(field.value.kind, "coalesce");
});

test("a call as the `??` default in a literal field is E_PARSE", () => {
  const err = parseErr(["const r = { o: file.owner ?? mk(x) }"]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /\?\? default must be a literal or a name/);
});

// --- catch / recover on a literal ------------------------------------------

test("catch on a const literal is E_PARSE with the bind hint", () => {
  const err = parseErr(['const r = { a: "x" } catch (e) { log "nope" }']);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /bind the call to its own const to handle its failure/);
});

test("recover on a return literal is E_PARSE", () => {
  const err = parseErr(['return { a: "x" } recover (e) { log "nope" }']);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /bind the call to its own const to handle its failure/);
});

test("catch on a literal step stays disallowed even with an async field", () => {
  const err = parseErr(["const r = { a: async save(file) } catch (e) { log \"nope\" }"]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /bind the call to its own const to handle its failure/);
});
