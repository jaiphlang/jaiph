// `def name(params): T` return-type header (typed-records 6/11). The optional
// `: type_expr` sits between `)` and `{`, on module-level and nested defs, with
// or without `export`. Malformed forms (`def f():`, `def f() Review {`) are
// `E_PARSE` with a line and column.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { JaiphError } from "../errors";

/** Capture a parse error's {code, line, col, message}. */
function parseErr(src: string): { code: string; line: number; col: number; message: string } {
  try {
    parsejaiph(src, "test.jh");
  } catch (e) {
    const je = e as JaiphError;
    return { code: je.code, line: je.line, col: je.col, message: je.message };
  }
  throw new Error("expected a parse error");
}

test("return type: no params", () => {
  const mod = parsejaiph("def tags(): Review {\n  return r\n}", "test.jh");
  assert.deepEqual(mod.defs[0].returnType, { kind: "type_ref", name: "Review", loc: { line: 1, col: 13 } });
});

test("return type: with params", () => {
  const mod = parsejaiph("def review(diff, note): Review {\n  return r\n}", "test.jh");
  assert.deepEqual(mod.defs[0].params, ["diff", "note"]);
  assert.deepEqual(mod.defs[0].returnType, { kind: "type_ref", name: "Review", loc: { line: 1, col: 25 } });
});

test("return type: export def", () => {
  const mod = parsejaiph("export def main(): Review {\n  return r\n}", "test.jh");
  assert.ok(mod.exports.includes("main"));
  assert.deepEqual(mod.defs[0].returnType, { kind: "type_ref", name: "Review", loc: { line: 1, col: 20 } });
});

test("return type: imported-type reference alias.Name", () => {
  const mod = parsejaiph("def review(): lib.Review {\n  return r\n}", "test.jh");
  assert.deepEqual(mod.defs[0].returnType, { kind: "type_ref", name: "Review", alias: "lib", loc: { line: 1, col: 15 } });
});

test("return type: array and scalar forms", () => {
  const arr = parsejaiph("def tags(): [string] {\n  return r\n}", "test.jh");
  assert.deepEqual(arr.defs[0].returnType, { kind: "array", element: { kind: "scalar", type: "string" } });
  const scalar = parsejaiph("def name(): string {\n  return r\n}", "test.jh");
  assert.deepEqual(scalar.defs[0].returnType, { kind: "scalar", type: "string" });
});

test("return type: inline record, its own braces are not the body", () => {
  const mod = parsejaiph("def mk(): { ok: boolean } {\n  return r\n}", "test.jh");
  assert.deepEqual(mod.defs[0].returnType, {
    kind: "record",
    fields: [{ name: "ok", type: { kind: "scalar", type: "boolean" } }],
  });
});

test("return type: nested def carries its own return type", () => {
  const src = ["def outer() {", "  def inner(): Review {", "    return r", "  }", "  inner()", "}"].join("\n");
  const mod = parsejaiph(src, "test.jh");
  const nested = mod.defs[0].steps.find((s) => s.type === "local_decl");
  assert.ok(nested && nested.type === "local_decl" && nested.decl.kind === "def");
  if (nested.type === "local_decl" && nested.decl.kind === "def") {
    assert.deepEqual(nested.decl.def.returnType, { kind: "type_ref", name: "Review", loc: { line: 2, col: 16 } });
  }
});

test("untyped def has no returnType", () => {
  const mod = parsejaiph("def plain() {\n  return r\n}", "test.jh");
  assert.equal(mod.defs[0].returnType, undefined);
});

test("malformed: def f(): with no type is E_PARSE at the colon", () => {
  const e = parseErr("def f():\n  return r\n}");
  assert.equal(e.code, "E_PARSE");
  assert.equal(e.line, 1);
  assert.equal(e.col, 8);
  assert.match(e.message, /def return type is empty/);
});

test("malformed: a record return type opened across lines names the one-line rule", () => {
  const e = parseErr("def f(): {\n  a: string\n} {\n  return r\n}");
  assert.equal(e.code, "E_PARSE");
  assert.deepEqual([e.line, e.col], [1, 8]);
  assert.match(e.message, /def return type is empty: .*; a return type must fit on the def line, so name a longer record with type R = \{ … \}/);
  // A bare `def f():` (no brace) keeps the short message.
  assert.doesNotMatch(parseErr("def f():\n  return r\n}").message, /fit on the def line/);
});

test("malformed: def f() Review { needs a colon, E_PARSE with column", () => {
  const e = parseErr("def f() Review {\n  return r\n}");
  assert.equal(e.code, "E_PARSE");
  assert.equal(e.line, 1);
  assert.equal(e.col, 9);
  assert.match(e.message, /def return type needs a colon/);
});

test("return type: a stray token before the brace is reported at that token", () => {
  for (const [head, tok, col] of [
    ["string]", "]", 16],
    ["[string]]", "]", 18],
    ["{ a: string }}", "}", 23],
    ["string x", "x", 17],
    ["string,", ",", 16],
  ] as const) {
    const e = parseErr(`def f(): ${head} {\n  return "x"\n}`);
    assert.equal(e.code, "E_PARSE", head);
    assert.equal(e.line, 1, head);
    assert.equal(e.col, col, head);
    assert.match(e.message, new RegExp(`unexpected "\\${tok}" after the type`), head);
  }
  // With no brace at all, the require-braces message stays.
  assert.match(parseErr("def f(): string\n").message, /def declarations require braces/);
});
