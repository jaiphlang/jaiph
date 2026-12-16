// The one type parser (`type-expr.ts`) over main-lexer tokens, and the one
// printer (`printType`). Every type position goes through these; the position
// tests (def params, returns, fold, channels, …) live next to their parsers.

import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { tokenize } from "./lexer";
import { parseTypeSpan, type OptionalRule } from "./type-expr";
import { printType, unwrapOptional, type TypeExpr } from "../prompt-schema";
import type { JaiphError } from "../errors";

const S = (type: "string" | "number" | "boolean"): TypeExpr => ({ kind: "scalar", type });
const opt = (type: TypeExpr): TypeExpr => ({ kind: "optional", type });
/** A type reference; `loc` is the position of its first token (the alias, if any). */
const ref = (name: string, col: number, alias?: string): TypeExpr =>
  alias ? { kind: "type_ref", name, alias, loc: { line: 1, col } } : { kind: "type_ref", name, loc: { line: 1, col } };

function parse(src: string, rule: OptionalRule = "reject"): TypeExpr {
  const toks = tokenize(src, "t.jh");
  return parseTypeSpan("t.jh", toks, 0, toks.length, rule);
}

function err(src: string, rule: OptionalRule = "reject"): { code: string; col: number; line: number; message: string } {
  try {
    parse(src, rule);
  } catch (e) {
    const je = e as JaiphError;
    return { code: je.code, col: je.col, line: je.line, message: je.message };
  }
  throw new Error(`expected ${src} to fail`);
}

describe("type grammar — scalars, enums, references", () => {
  it("parses the three scalar keywords", () => {
    assert.deepEqual(parse("string"), S("string"));
    assert.deepEqual(parse("number"), S("number"));
    assert.deepEqual(parse("boolean"), S("boolean"));
  });

  it("reads any other name as a type reference, whatever its case", () => {
    assert.deepEqual(parse("Review"), ref("Review", 1));
    assert.deepEqual(parse("review"), ref("review", 1));
    assert.deepEqual(parse("String"), ref("String", 1));
    assert.deepEqual(parse("lib.Review"), ref("Review", 1, "lib"));
    assert.deepEqual(parse("lib.review"), ref("review", 1, "lib"));
  });

  it("parses a string enum, decoding escaped quotes", () => {
    assert.deepEqual(parse('"approve" | "reject" | "unsure"'), { kind: "enum", values: ["approve", "reject", "unsure"] });
    assert.deepEqual(parse('"a\\"b"'), { kind: "enum", values: ['a"b'] });
  });

  it("rejects an empty enum option and an unquoted union", () => {
    assert.match(err('"a" | ').message, /empty option/);
    assert.match(err('"a" | | "b"').message, /empty option/);
    const union = err("string | number");
    assert.equal(union.code, "E_PARSE");
    assert.match(union.message, /quoted string literals/);
  });
});

describe("type grammar — records and arrays", () => {
  it("parses nested records, arrays of records and arrays of arrays", () => {
    assert.deepEqual(parse('{ changes: [{ path: string, owner: { name: string }, kind: "add" | "del" }], grid: [[number]] }'), {
      kind: "record",
      fields: [
        {
          name: "changes",
          type: {
            kind: "array",
            element: {
              kind: "record",
              fields: [
                { name: "path", type: S("string") },
                { name: "owner", type: { kind: "record", fields: [{ name: "name", type: S("string") }] } },
                { name: "kind", type: { kind: "enum", values: ["add", "del"] } },
              ],
            },
          },
        },
        { name: "grid", type: { kind: "array", element: { kind: "array", element: S("number") } } },
      ],
    });
  });

  it("parses an empty record and trailing / newline separators", () => {
    assert.deepEqual(parse("{}"), { kind: "record", fields: [] });
    const expected = { kind: "record", fields: [{ name: "a", type: S("string") }, { name: "b", type: S("number") }] };
    assert.deepEqual(parse("{ a: string, b: number, }"), expected);
    assert.deepEqual(parse("{\n  a: string\n  b: number\n}"), expected);
  });

  it("wraps an optional field's type in one optional node", () => {
    assert.deepEqual(parse('{ note: string?, verdict: "pass" | "fail"?, tags: [string]?, inner: { x: string }? }'), {
      kind: "record",
      fields: [
        { name: "note", type: opt(S("string")) },
        { name: "verdict", type: opt({ kind: "enum", values: ["pass", "fail"] }) },
        { name: "tags", type: opt({ kind: "array", element: S("string") }) },
        { name: "inner", type: opt({ kind: "record", fields: [{ name: "x", type: S("string") }] }) },
      ],
    });
  });

  it("rejects malformed records and arrays", () => {
    assert.match(err("{ items: string[] }").message, /postfix \[\]/);
    assert.match(err("{ a: string").message, /unterminated '\{'/);
    assert.match(err("{ xs: [string }").message, /expected '\]'/);
    assert.match(err("{ xs: [] }").message, /needs an element type/);
    assert.match(err("{ badentry }").message, /expected "fieldName: type"/);
    assert.equal(err("{ constructor: string }").code, "E_VALIDATE");
  });
});

describe("type grammar — optional T?", () => {
  it("allows a top-level T? only where the position allows it", () => {
    assert.deepEqual(parse("Review?", "allow"), opt(ref("Review", 1)));
    const bare = err("string?");
    assert.equal(bare.code, "E_VALIDATE");
    assert.match(bare.message, /a type cannot be optional; write \? where the type is used$/);
  });

  it("rejects the old name?: T spelling, an optional array element and T??", () => {
    const old = err("{ note?: string }");
    assert.equal(old.code, "E_PARSE");
    assert.match(old.message, /optional is written on the type: name: T\?$/);
    const el = err("{ tags: [string?] }");
    assert.equal(el.code, "E_VALIDATE");
    assert.match(el.message, /array elements cannot be optional$/);
    assert.equal(err("{ note: string?? }").code, "E_PARSE");
    assert.equal(err("string??", "allow").code, "E_PARSE");
  });
});

describe("type grammar — errors point at the token", () => {
  it("reports the column of a bad token deep inside a type", () => {
    // `{ a: [strin` is fine (a type name); the stray `1` is not a type.
    const e = err("{ a: { b: [1] } }");
    assert.deepEqual([e.line, e.col], [1, 12]);
    assert.match(e.message, /expected a type, got "1"/);
  });

  it("reports a leftover token after the type at its own column", () => {
    const e = err("string number");
    assert.deepEqual([e.code, e.col], ["E_PARSE", 8]);
    assert.match(e.message, /unexpected "number" after the type/);
  });

  it("reports a bad token on a later line of a multi-line record", () => {
    const e = err("{\n  a: string\n  b: 1\n}");
    assert.deepEqual([e.line, e.col], [3, 6]);
  });
});

describe("printType — the one printer", () => {
  it("prints every node in its canonical source spelling and round-trips", () => {
    const cases = [
      "string",
      "lib.Review",
      '"a" | "b"',
      "[[number]]",
      "{}",
      '{ a: string?, b: [{ c: "x" | "y" }]?, d: Item }',
    ];
    for (const src of cases) {
      assert.equal(printType(parse(src)), src);
      assert.deepEqual(parse(printType(parse(src))), parse(src));
    }
    assert.equal(printType(opt(S("number"))), "number?");
  });

  it("unwrapOptional reads the slot's definite type and optionality", () => {
    assert.deepEqual(unwrapOptional(opt(S("string"))), { type: S("string"), optional: true });
    assert.deepEqual(unwrapOptional(S("string")), { type: S("string"), optional: false });
  });
});
