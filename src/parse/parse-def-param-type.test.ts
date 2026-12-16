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
  assert.deepEqual(mod.defs[0].paramTypes, { r: { kind: "type_ref", name: "Review", loc: { line: 1, col: 14 } } });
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
    c: { kind: "type_ref", name: "Review", alias: "lib", loc: { line: 1, col: 34 } },
  });
});

test("an inline record type with commas is one parameter", () => {
  const mod = parsejaiph("def f(r: { a: string, b: string }, note) {\n  log \"x\"\n}", "test.jh");
  assert.deepEqual(mod.defs[0].params, ["r", "note"]);
  assert.deepEqual(mod.defs[0].paramTypes!.r, {
    kind: "record",
    fields: [
      { name: "a", type: { kind: "scalar", type: "string" } },
      { name: "b", type: { kind: "scalar", type: "string" } },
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
    assert.deepEqual(local.decl.def.paramTypes, { r: { kind: "type_ref", name: "Review", loc: { line: 2, col: 16 } } });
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

// --- Parameter defaults (`name: T = default`) -------------------------------

test("a scalar default records its type and value", () => {
  const mod = parsejaiph('def greet(name: string = "world", punct: string = "!") {\n  log "x"\n}', "test.jh");
  assert.deepEqual(mod.defs[0].paramTypes, {
    name: { kind: "scalar", type: "string" },
    punct: { kind: "scalar", type: "string" },
  });
  assert.deepEqual(mod.defs[0].paramDefaults, {
    name: { kind: "literal", raw: '"world"' },
    punct: { kind: "literal", raw: '"!"' },
  });
});

test("number, boolean, const-name, record, and array defaults", () => {
  const mod = parsejaiph(
    [
      "const base = 3",
      "def f(n: number = 1, flag: boolean = true, m: number = base, cfg: { a: string } = { a: \"b\" }, xs: [string] = [\"x\"]) {",
      "  log \"x\"",
      "}",
    ].join("\n"),
    "test.jh",
  );
  const d = mod.defs[0].paramDefaults!;
  assert.deepEqual(d.n, { kind: "literal", raw: "1" });
  assert.deepEqual(d.flag, { kind: "literal", raw: "true" });
  assert.deepEqual(d.m, { kind: "name", name: "base" });
  assert.equal(d.cfg!.kind, "data_lit");
  assert.equal(d.xs!.kind, "data_lit");
});

test("a negative number default (-1, -0.5) is a number literal", () => {
  const mod = parsejaiph('def f(n: number = -1, x: number = -0.5) {\n  log "x"\n}', "test.jh");
  assert.deepEqual(mod.defs[0].paramDefaults, {
    n: { kind: "literal", raw: "-1" },
    x: { kind: "literal", raw: "-0.5" },
  });
});

test("a defaulted parameter after a required one is allowed", () => {
  const mod = parsejaiph('def f(a, b: string = "x") {\n  log "x"\n}', "test.jh");
  assert.deepEqual(mod.defs[0].params, ["a", "b"]);
  assert.deepEqual(mod.defs[0].paramDefaults, { b: { kind: "literal", raw: '"x"' } });
});

test("an untyped default is E_PARSE with a typed hint", () => {
  const e = parseErr('def main(a = "x") {\n  log "x"\n}');
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /a parameter default needs a type: write a: string = "x"/);
});

test("an optional type with a default is E_PARSE (not both)", () => {
  const e = parseErr('def main(a: string? = "x") {\n  log "x"\n}');
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /either optional \(T\?\) or has a default, not both/);
});

test("a required parameter after a defaulted one is E_PARSE", () => {
  const e = parseErr('def f(a: string = "x", b) {\n  log "x"\n}');
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /optional parameters must come after required ones/);
});

test("a named prompt accepts a typed default but a bare type is still text", () => {
  const mod = parsejaiph('prompt greet(name: string = "world") = "Hi ${name}"', "test.jh");
  assert.deepEqual(mod.prompts![0].paramTypes, { name: { kind: "scalar", type: "string" } });
  assert.deepEqual(mod.prompts![0].paramDefaults, { name: { kind: "literal", raw: '"world"' } });
  const e = parseErr('prompt greet(name: string) = "Hi"');
  assert.match(e.message, /prompt parameters are text/);
});
