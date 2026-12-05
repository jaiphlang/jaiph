// Typed def parameters (`def apply(r: Review, note)`, typed-records 7/11). An
// unannotated parameter stays `string`; an annotation is parsed through the
// shared type grammar and stored on `Def.paramTypes` by name. A typed prompt
// parameter is `E_PARSE` (`prompt parameters are text`).

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { JaiphError } from "../errors";

function parseErr(src: string): { code: string; line: number; col: number; message: string } {
  try {
    parsejaiph(src, "test.jh");
  } catch (e) {
    const je = e as JaiphError;
    return { code: je.code, line: je.line, col: je.col, message: je.message };
  }
  throw new Error("expected a parse error");
}

test("one typed parameter, one untyped", () => {
  const mod = parsejaiph("def apply(r: Review, note) {\n  log \"x\"\n}", "test.jh");
  assert.deepEqual(mod.defs[0].params, ["r", "note"]);
  assert.deepEqual(mod.defs[0].paramTypes, { r: { kind: "type_ref", name: "Review" } });
});

test("no annotation leaves paramTypes absent", () => {
  const mod = parsejaiph("def apply(a, b) {\n  log \"x\"\n}", "test.jh");
  assert.equal(mod.defs[0].paramTypes, undefined);
});

test("scalar, array, and imported-type annotations", () => {
  const mod = parsejaiph("def f(a: string, b: [string], c: lib.Review) {\n  log \"x\"\n}", "test.jh");
  assert.deepEqual(mod.defs[0].paramTypes, {
    a: { kind: "scalar", type: "string" },
    b: { kind: "array", element: { kind: "scalar", type: "string" } },
    c: { kind: "type_ref", name: "Review", alias: "lib" },
  });
});

test("an inline record type with commas is one parameter", () => {
  const mod = parsejaiph("def f(r: { a: string, b: string }, note) {\n  log \"x\"\n}", "test.jh");
  assert.deepEqual(mod.defs[0].params, ["r", "note"]);
  assert.deepEqual(mod.defs[0].paramTypes!.r, {
    kind: "record",
    fields: [
      { name: "a", optional: false, type: { kind: "scalar", type: "string" } },
      { name: "b", optional: false, type: { kind: "scalar", type: "string" } },
    ],
  });
});

test("typed parameter on a nested def", () => {
  const mod = parsejaiph(
    "def outer() {\n  def inner(r: Review) {\n    log \"x\"\n  }\n  inner(r)\n}",
    "test.jh",
  );
  const local = mod.defs[0].steps.find((s) => s.type === "local_decl");
  assert.ok(local && local.type === "local_decl" && local.decl.kind === "def");
  if (local && local.type === "local_decl" && local.decl.kind === "def") {
    assert.deepEqual(local.decl.def.paramTypes, { r: { kind: "type_ref", name: "Review" } });
  }
});

test("a typed prompt parameter is E_PARSE (prompt parameters are text)", () => {
  const e = parseErr('prompt greet(r: Review) = "hi"');
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /prompt parameters are text/);
});

test("an empty type after the colon is E_PARSE", () => {
  const e = parseErr("def f(r: ) {\n  log \"x\"\n}");
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /empty type/);
});
