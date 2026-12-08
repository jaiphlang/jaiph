// Parser behaviour for the postfix `fold`
// (`SOURCE fold (acc: T = init, x) { ... }`): the form in `const` and `return`,
// the source variants (name / field path / index / `?? []`), a missing annotation
// or starting value, and `catch` on the fold.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { Expr, StepDef } from "../types";

function firstStep(body: string[]): StepDef {
  const src = ["export def main(r, files) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
  return parsejaiph(src, "test.jh").defs[0]!.steps[0]!;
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

function constFold(body: string[]): Extract<Expr, { kind: "fold" }> {
  const step = firstStep(body);
  assert.equal(step.type, "const");
  const v = (step as Extract<StepDef, { type: "const" }>).value;
  assert.equal(v.kind, "fold");
  return v as Extract<Expr, { kind: "fold" }>;
}

test("const multi-line fold over a name source", () => {
  const f = constFold([
    "const summary = chunks fold (acc: string = \"\", chunk) {",
    "  return \"${acc}${chunk}\"",
    "}",
  ]);
  assert.equal(f.sourceVar, "chunks");
  assert.equal(f.accName, "acc");
  assert.equal(f.elemName, "chunk");
  assert.equal(f.accType.kind, "scalar");
  assert.deepEqual(f.init, { kind: "literal", raw: '""' });
  assert.equal(f.coalesce, undefined);
  assert.equal(f.body.length, 1);
  assert.equal(f.body[0]!.type, "return");
});

test("inline one-line fold body", () => {
  const f = constFold(['const s = xs fold (acc: string = "", x) { return acc }']);
  assert.equal(f.body.length, 1);
  assert.equal(f.body[0]!.type, "return");
});

test("fold in return position", () => {
  const step = firstStep([
    "return r.steps fold (acc: string = \"\", s) {",
    "  return acc",
    "}",
  ]);
  assert.equal(step.type, "return");
  const v = (step as Extract<StepDef, { type: "return" }>).value;
  assert.equal(v.kind, "fold");
  assert.equal((v as Extract<Expr, { kind: "fold" }>).sourceVar, "r.steps");
});

test("fold after a field path", () => {
  const f = constFold(['const o = r.files fold (acc: string = "", f) { return acc }']);
  assert.equal(f.sourceVar, "r.files");
});

test("fold after an index", () => {
  const f = constFold(['const o = r.groups[0] fold (acc: string = "", g) { return acc }']);
  assert.equal(f.sourceVar, "r.groups[0]");
});

test("fold after a ?? [] coalesced source", () => {
  const f = constFold(['const o = r.files ?? [] fold (acc: string = "", f) { return acc }']);
  assert.equal(f.sourceVar, "r.files");
  assert.equal(f.coalesce?.source, "r.files");
  assert.equal(f.coalesce?.default.kind, "data_lit");
});

test("record-literal starting value", () => {
  const f = constFold([
    'const o = xs fold (acc: Plan = { done: [], notes: "" }, step) {',
    "  return acc",
    "}",
  ]);
  assert.equal(f.init.kind, "data_lit");
});

test("missing annotation is E_PARSE", () => {
  const err = parseErr(['const o = xs fold (acc = "", x) { return acc }']);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /fold needs a typed accumulator with a starting value/);
});

test("missing starting value is E_PARSE", () => {
  const err = parseErr(["const o = xs fold (acc: string, x) { return acc }"]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /fold needs a typed accumulator with a starting value/);
});

test("catch on an inline fold is E_PARSE with the fold-specific message", () => {
  const err = parseErr(['const o = xs fold (acc: string = "", x) { return acc } catch (e) { log e }']);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /catch \/ recover cannot attach to a fold; bind its inputs first or catch inside the body/);
});

test("catch on a multi-line fold's closing `}` line is E_PARSE with the fold-specific message", () => {
  // The common form `} catch (e) {` previously fell through to the generic
  // "not a statement; put the command in a script"; it must name the fold instead.
  const err = parseErr([
    'const o = xs fold (acc: string = "", x) {',
    "  return acc",
    "} catch (e) {",
    "  log e",
    "}",
  ]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /catch \/ recover cannot attach to a fold; bind its inputs first or catch inside the body/);
});

test("recover on a multi-line fold (catch on its own line after `}`) is E_PARSE with the fold-specific message", () => {
  const err = parseErr([
    'const o = xs fold (acc: string = "", x) {',
    "  return acc",
    "}",
    "recover (e) {",
    "  return acc",
    "}",
  ]);
  assert.equal(err?.code, "E_PARSE");
  assert.match(err!.message, /catch \/ recover cannot attach to a fold/);
});

test("a def named fold called with no source is still a call, not a fold", () => {
  const step = firstStep(["const o = fold(x)"]);
  assert.equal(step.type, "const");
  assert.equal((step as Extract<StepDef, { type: "const" }>).value.kind, "call");
});
