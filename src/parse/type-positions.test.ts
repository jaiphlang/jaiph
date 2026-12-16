// Every type position parses through the one type parser into a `TypeExpr`
// (printed here with the one printer, `printType`): type declarations, def
// parameters and return types, named-prompt parameters, `const` annotations
// (module level and in a def), `fold` accumulators, channel payloads, and the
// `returns` of a script, an `import script`, a named prompt and a prompt step.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import { printType, type TypeExpr } from "../prompt-schema";
import type { JaiphError } from "../errors";
import type { Expr, StepDef } from "../types";

const p = (t: TypeExpr | undefined): string => (t ? printType(t) : "(none)");

function parseErr(src: string): { code: string; line: number; col: number; message: string } {
  try {
    parsejaiph(src, "t.jh");
  } catch (e) {
    const je = e as JaiphError;
    return { code: je.code, line: je.line, col: je.col, message: je.message };
  }
  throw new Error("expected a parse error");
}

const REVIEW = '{ status: "approve" | "reject", changes: [{ path: string, note: string? }], meta: { owner: string } }';

const SRC = [
  'import script "./load.py" as load returns { ok: boolean, rows: [{ id: number }] }',
  `type Review = ${REVIEW}`,
  "channel findings: [Review]",
  "const tiers: [{ name: string, n: number }] = [{ name: \"a\", n: 1 }]",
  "script names = 'cat x' returns [Review]",
  'prompt ask(topic, n: number = 3) = "Ask ${topic}" returns { answer: "yes" | "no" }',
  "def check(r: Review, note: string?, tags: [string] = []): Review? {",
  '  const one: { a: [[string]] } = { a: [] }',
  '  const v = prompt "x" returns {',
  '    verdict: "pass" | "fail",',
  "    items: [{ path: string }],",
  "  }",
  '  const total = tags fold (acc: number? = 0, t) {',
  "    return acc",
  "  }",
  "  return r",
  "}",
  "",
].join("\n");

function constValue(steps: StepDef[], name: string): { value: Expr; annotation?: TypeExpr } {
  const s = steps.find((x) => x.type === "const" && x.name === name);
  assert.ok(s && s.type === "const");
  return { value: s.value, annotation: s.annotation };
}

test("every type position parses into a TypeExpr (nested records, arrays of records, enums, optional)", () => {
  const mod = parsejaiph(SRC, "t.jh");
  assert.equal(p(mod.scriptImports![0].returns), "{ ok: boolean, rows: [{ id: number }] }");
  assert.equal(p(mod.types![0].type), REVIEW);
  assert.equal(p(mod.channels[0].payloadType), "[Review]");
  assert.equal(p(mod.envDecls![0].annotation), "[{ name: string, n: number }]");
  assert.equal(p(mod.scripts[0].returns), "[Review]");
  const ask = mod.prompts![0];
  assert.equal(p(ask.paramTypes!.n), "number");
  assert.equal(p(ask.returns), '{ answer: "yes" | "no" }');
  const def = mod.defs[0];
  assert.equal(p(def.paramTypes!.r), "Review");
  assert.equal(p(def.paramTypes!.note), "string?");
  assert.equal(p(def.paramTypes!.tags), "[string]");
  assert.equal(p(def.returnType), "Review?");
  assert.equal(p(constValue(def.steps, "one").annotation), "{ a: [[string]] }");
  const v = constValue(def.steps, "v").value;
  assert.ok(v.kind === "prompt");
  assert.equal(p(v.returns), '{ verdict: "pass" | "fail", items: [{ path: string }] }');
  const total = constValue(def.steps, "total").value;
  assert.ok(total.kind === "fold");
  assert.equal(p(total.accType), "number?");
});

test("T? is one optional node, read the same at a field, a parameter, a def return and a fold accumulator", () => {
  const mod = parsejaiph(SRC, "t.jh");
  const opt = (t: TypeExpr | undefined): TypeExpr | undefined => (t?.kind === "optional" ? t.type : undefined);
  const review = mod.types![0].type;
  assert.ok(review.kind === "record");
  const changes = review.fields[1]!.type;
  assert.ok(changes.kind === "array" && changes.element.kind === "record");
  assert.deepEqual(opt(changes.element.fields[1]!.type), { kind: "scalar", type: "string" });
  assert.deepEqual(opt(mod.defs[0].paramTypes!.note), { kind: "scalar", type: "string" });
  assert.equal(opt(mod.defs[0].returnType)?.kind, "type_ref");
  const total = constValue(mod.defs[0].steps, "total").value;
  assert.ok(total.kind === "fold");
  assert.deepEqual(opt(total.accType), { kind: "scalar", type: "number" });
});

test("positions that forbid T? keep their errors", () => {
  assert.match(parseErr("type X = string?\n").message, /E_VALIDATE a type cannot be optional; write \? where the type is used/);
  assert.match(parseErr('const x: string? = "a"\n').message, /a type cannot be optional/);
  assert.match(parseErr("channel c: string?\n").message, /a type cannot be optional/);
  assert.match(parseErr("script s = 'x' returns { a: string }?\n").message, /a type cannot be optional/);
  assert.match(parseErr("type T = { a: [string?] }\n").message, /E_VALIDATE array elements cannot be optional/);
});

test("a bad token deep inside a type points at that token", () => {
  const e = parseErr("def f(r: { a: [string string] }) {\n  log \"x\"\n}\n");
  assert.equal(e.code, "E_PARSE");
  assert.equal(e.line, 1);
  assert.equal(e.col, 23);
  const multi = parseErr(["type R = {", "  a: string,", "  b: [{ c: number, d: }],", "}", ""].join("\n"));
  assert.equal(multi.code, "E_PARSE");
  assert.equal(multi.line, 3);
  assert.equal(multi.col, 23);
});

test("a quoted returns is E_PARSE with the unquoted form as a hint, at every returns position", () => {
  const hint = /E_PARSE returns takes an unquoted type, not a string: returns \{ s: "a" \| "b" \}/;
  const quoted = String.raw`"{ s: \"a\" | \"b\" }"`;
  const cases: Array<[string, number, number]> = [
    [`script s = 'x' returns ${quoted}\n`, 1, 24],
    [`import script "./a.py" as a returns ${quoted}\n`, 1, 37],
    [`prompt q() = "x" returns ${quoted}\n`, 1, 26],
    [`export def main() {\n  const r = prompt "x" returns ${quoted}\n}\n`, 2, 32],
    [`export def main() {\n  const r = prompt """\n  x\n  """ returns ${quoted}\n}\n`, 4, 15],
  ];
  for (const [src, line, col] of cases) {
    const e = parseErr(src);
    assert.match(e.message, hint, src);
    assert.equal(e.line, line, src);
    assert.equal(e.col, col, src);
  }
});

test("a prompt field in a record literal leaves the separator after its returns type", () => {
  const mod = parsejaiph(
    [
      "export def main() {",
      "  const r = {",
      '    a: prompt "x" returns { s: string },',
      '    b: prompt "y" returns Review',
      "  }",
      '  const one = { c: prompt "z" returns [string], d: "k" }',
      "}",
      "",
    ].join("\n"),
    "t.jh",
  );
  const lit = constValue(mod.defs[0].steps, "r").value;
  assert.ok(lit.kind === "record_lit");
  assert.deepEqual(lit.fields.map((f) => f.name), ["a", "b"]);
  const a = lit.fields[0]!.value;
  assert.ok(a.kind === "prompt");
  assert.equal(p(a.returns), "{ s: string }");
  const one = constValue(mod.defs[0].steps, "one").value;
  assert.ok(one.kind === "record_lit");
  assert.deepEqual(one.fields.map((f) => f.name), ["c", "d"]);
});

test("an import script returns record may span lines, like a named script's", () => {
  const mod = parsejaiph(
    [
      'import script "./load.py" as load returns {',
      "  ok: boolean,",
      '  rows: [{ id: number, kind: "a" | "b" }]',
      "}",
      'import script "./b.py" as b returns [',
      "  string",
      "]",
      "export def main() {",
      "  const r = load()",
      '  log "${r.ok}"',
      "}",
      "",
    ].join("\n"),
    "t.jh",
  );
  const [load, b] = mod.scriptImports!;
  assert.equal(p(load!.returns), '{ ok: boolean, rows: [{ id: number, kind: "a" | "b" }] }');
  assert.equal(p(b!.returns), "[string]");
  assert.equal(mod.defs[0]!.name, "main");
  const bad = parseErr(['import script "./a.py" as a returns {', "  ok: strin g", "}", ""].join("\n"));
  assert.deepEqual([bad.code, bad.line, bad.col], ["E_PARSE", 2, 13]);
  assert.match(bad.message, /after field "ok", got "g"/);
});

test("a record that runs on into the next declaration is reported at the first token outside it", () => {
  for (const head of ["type R = { a: string", "script s = 'x' returns { a: string", 'import script "./a.py" as a returns { a: string']) {
    const e = parseErr([head, "export def main() {", '  log "x"', "}", ""].join("\n"));
    assert.equal(e.code, "E_PARSE", head);
    assert.match(e.message, /invalid record field: expected "fieldName: type" \(got export\)/, head);
    assert.deepEqual([e.line, e.col], [2, 1], head);
  }
  const missingColon = parseErr("type R = { a string }\n");
  assert.match(missingColon.message, /\(got a\)/);
  assert.deepEqual([missingColon.line, missingColon.col], [1, 12]);
});
