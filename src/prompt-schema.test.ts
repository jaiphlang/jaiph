import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { parseReturnsSchema, parseTypeExpr, schemaFieldNames } from "./prompt-schema";

function ok(raw: string) {
  const r = parseReturnsSchema(raw);
  assert.ok(r.ok, `expected ${raw} to parse: ${r.ok ? "" : r.message}`);
  return r.fields;
}

function err(raw: string): { code: "E_PARSE" | "E_SCHEMA" | "E_VALIDATE"; message: string } {
  const r = parseReturnsSchema(raw);
  assert.ok(!r.ok, `expected ${raw} to fail`);
  return { code: r.code, message: r.message };
}

describe("parseReturnsSchema — flat schemas (unchanged behavior)", () => {
  it("parses scalar fields", () => {
    assert.deepEqual(ok("{ name: string, count: number, active: boolean }"), [
      { name: "name", optional: false, type: { kind: "scalar", type: "string" } },
      { name: "count", optional: false, type: { kind: "scalar", type: "number" } },
      { name: "active", optional: false, type: { kind: "scalar", type: "boolean" } },
    ]);
  });

  it("parses empty braces as no fields", () => {
    assert.deepEqual(ok("{ }"), []);
    assert.deepEqual(ok("{}"), []);
  });

  it("accepts case-insensitive scalar types", () => {
    assert.deepEqual(ok("{ a: String, b: NUMBER, c: Boolean }"), [
      { name: "a", optional: false, type: { kind: "scalar", type: "string" } },
      { name: "b", optional: false, type: { kind: "scalar", type: "number" } },
      { name: "c", optional: false, type: { kind: "scalar", type: "boolean" } },
    ]);
  });

  it("keeps the legacy E_SCHEMA code/messages for legacy failures", () => {
    assert.deepEqual(err(""), { code: "E_SCHEMA", message: "returns schema cannot be empty" });
    const unsupported = err("{ foo: object }");
    assert.equal(unsupported.code, "E_SCHEMA");
    assert.match(unsupported.message, /unsupported type in returns schema: "object"/);
    const malformed = err("{ badentry }");
    assert.equal(malformed.code, "E_SCHEMA");
    assert.match(malformed.message, /invalid returns schema entry: expected/);
  });
});

describe("parseReturnsSchema — string enums", () => {
  it("parses a union of string literals", () => {
    assert.deepEqual(ok('{ status: "approve" | "reject" | "unsure" }'), [
      { name: "status", optional: false, type: { kind: "enum", values: ["approve", "reject", "unsure"] } },
    ]);
  });

  it("parses a single-literal enum", () => {
    assert.deepEqual(ok('{ status: "approve" }'), [
      { name: "status", optional: false, type: { kind: "enum", values: ["approve"] } },
    ]);
  });

  it("rejects a trailing pipe as E_PARSE", () => {
    const r = err('{ status: "a" | }');
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /empty option/);
  });

  it("rejects an empty enum option as E_PARSE", () => {
    const r = err('{ status: "a" | | "b" }');
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /empty option/);
  });

  it("rejects an unquoted union (type-union) as E_PARSE", () => {
    const r = err("{ status: string | number }");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /quoted string literals/);
  });
});

describe("parseReturnsSchema — nesting, arrays, optionals", () => {
  it("parses a nested record", () => {
    assert.deepEqual(ok("{ meta: { owner: string, tags: number } }"), [
      {
        name: "meta",
        optional: false,
        type: {
          kind: "record",
          fields: [
            { name: "owner", optional: false, type: { kind: "scalar", type: "string" } },
            { name: "tags", optional: false, type: { kind: "scalar", type: "number" } },
          ],
        },
      },
    ]);
  });

  it("parses an array of scalars", () => {
    assert.deepEqual(ok("{ tags: [string] }"), [
      { name: "tags", optional: false, type: { kind: "array", element: { kind: "scalar", type: "string" } } },
    ]);
  });

  it("parses an array of arrays", () => {
    assert.deepEqual(ok("{ grid: [[number]] }"), [
      {
        name: "grid",
        optional: false,
        type: { kind: "array", element: { kind: "array", element: { kind: "scalar", type: "number" } } },
      },
    ]);
  });

  it("parses an array of records with nested records", () => {
    assert.deepEqual(
      ok('{ changes: [{ path: string, owner: { name: string }, kind: "add" | "del" }] }'),
      [
        {
          name: "changes",
          optional: false,
          type: {
            kind: "array",
            element: {
              kind: "record",
              fields: [
                { name: "path", optional: false, type: { kind: "scalar", type: "string" } },
                {
                  name: "owner",
                  optional: false,
                  type: { kind: "record", fields: [{ name: "name", optional: false, type: { kind: "scalar", type: "string" } }] },
                },
                { name: "kind", optional: false, type: { kind: "enum", values: ["add", "del"] } },
              ],
            },
          },
        },
      ],
    );
  });

  it("parses optional fields written as a T? type suffix", () => {
    assert.deepEqual(ok("{ note: string?, meta: { a: number }? }"), [
      { name: "note", optional: true, type: { kind: "scalar", type: "string" } },
      { name: "meta", optional: true, type: { kind: "record", fields: [{ name: "a", optional: false, type: { kind: "scalar", type: "number" } }] } },
    ]);
  });

  it("marks an enum, array, or nested record optional with a trailing ? on the whole type", () => {
    assert.deepEqual(ok('{ verdict: "pass" | "fail"?, tags: [string]?, inner: { x: string }? }'), [
      { name: "verdict", optional: true, type: { kind: "enum", values: ["pass", "fail"] } },
      { name: "tags", optional: true, type: { kind: "array", element: { kind: "scalar", type: "string" } } },
      {
        name: "inner",
        optional: true,
        type: { kind: "record", fields: [{ name: "x", optional: false, type: { kind: "scalar", type: "string" } }] },
      },
    ]);
  });

  it("accepts a trailing separator", () => {
    assert.deepEqual(ok("{ a: string, b: number, }"), [
      { name: "a", optional: false, type: { kind: "scalar", type: "string" } },
      { name: "b", optional: false, type: { kind: "scalar", type: "number" } },
    ]);
  });

  it("accepts newline separators and a trailing newline", () => {
    assert.deepEqual(ok("{\n  a: string\n  b: number\n}"), [
      { name: "a", optional: false, type: { kind: "scalar", type: "string" } },
      { name: "b", optional: false, type: { kind: "scalar", type: "number" } },
    ]);
  });
});

describe("parseReturnsSchema — rejected forms", () => {
  it("rejects an empty enum option (trailing pipe) as E_PARSE", () => {
    assert.equal(err('{ status: "a" | }').code, "E_PARSE");
  });

  it("rejects postfix [] as E_PARSE", () => {
    const r = err("{ items: string[] }");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /postfix \[\]/);
  });

  it("rejects an unterminated record bracket as E_PARSE", () => {
    const r = err("{ a: string");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /unterminated '\{'/);
  });

  it("rejects an unterminated array bracket as E_PARSE", () => {
    const r = err("{ xs: [string }");
    assert.equal(r.code, "E_PARSE");
  });

  it("rejects an array with no element type as E_PARSE", () => {
    const r = err("{ xs: [] }");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /needs an element type/);
  });

  it("rejects a type reference inside a returns string as E_PARSE", () => {
    const r = err("{ r: Review }");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /type names are not allowed inside a returns string/);
  });

  it("rejects an aliased type reference inside a returns string as E_PARSE", () => {
    const r = err("{ r: lib.Review }");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /type names are not allowed inside a returns string/);
  });

  it("rejects a non-record top level as E_PARSE", () => {
    const r = err("string");
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /must be a record/);
  });
});

describe("optional is a T? type suffix", () => {
  it("rejects the old name?: T spelling as E_PARSE naming the type suffix", () => {
    const r = err("{ note?: string }");
    assert.equal(r.code, "E_PARSE");
    assert.equal(r.message, "optional is written on the type: name: T?");
  });

  it("rejects an optional array element [T?] as E_VALIDATE", () => {
    const r = err("{ tags: [string?] }");
    assert.equal(r.code, "E_VALIDATE");
    assert.equal(r.message, "array elements cannot be optional");
  });

  it("rejects a doubled suffix T?? as E_PARSE", () => {
    const r = err("{ note: string?? }");
    assert.equal(r.code, "E_PARSE");
  });

  it("rejects a bare optional type (type X = T?) as E_VALIDATE", () => {
    const r = parseTypeExpr("string?");
    assert.ok(!r.ok);
    assert.equal(r.code, "E_VALIDATE");
    assert.equal(r.message, "a type cannot be optional; write ? where the type is used");
  });

  it("rejects a doubled suffix at the top level as E_PARSE", () => {
    const r = parseTypeExpr("string??");
    assert.ok(!r.ok);
    assert.equal(r.code, "E_PARSE");
  });
});

describe("parseTypeExpr — type references are returned unresolved", () => {
  it("parses a bare TYPE_NAME reference", () => {
    const r = parseTypeExpr("Review");
    assert.ok(r.ok);
    assert.deepEqual(r.type, { kind: "type_ref", name: "Review" });
  });

  it("parses an aliased type reference", () => {
    const r = parseTypeExpr("lib.Review");
    assert.ok(r.ok);
    assert.deepEqual(r.type, { kind: "type_ref", name: "Review", alias: "lib" });
  });

  it("parses a top-level array of scalars", () => {
    const r = parseTypeExpr("[string]");
    assert.ok(r.ok);
    assert.deepEqual(r.type, { kind: "array", element: { kind: "scalar", type: "string" } });
  });

  it("rejects a lowercase type name after an alias as E_PARSE", () => {
    const r = parseTypeExpr("lib.review");
    assert.ok(!r.ok);
    assert.equal(r.code, "E_PARSE");
    assert.match(r.message, /uppercase/);
  });
});

describe("schemaFieldNames", () => {
  it("lists top-level names including enum, array, nested-record, and optional fields", () => {
    assert.deepEqual(
      schemaFieldNames('{ status: "a" | "b", changes: [{ path: string }], meta: { x: number }, note: string? }'),
      ["status", "changes", "meta", "note"],
    );
  });

  it("returns [] for empty schema and never throws on malformed input", () => {
    assert.deepEqual(schemaFieldNames("{}"), []);
    assert.deepEqual(schemaFieldNames("{ garbage }"), []);
    assert.doesNotThrow(() => schemaFieldNames("{ x: "));
  });
});
