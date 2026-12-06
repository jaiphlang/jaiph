import test from "node:test";
import assert from "node:assert/strict";
import { typeToJsonSchema } from "./type-json-schema";
import { buildTypeWorld, expandType } from "./type-world";
import { parsejaiph } from "./parser";
import type { TypeExpr } from "./prompt-schema";

// rule 1 of the MCP/serve typed-schema work: one mapping from a Jaiph type to a
// JSON Schema fragment, shared by `tools/list` input/output schemas and serve's
// OpenAPI request body. The helper takes an already-expanded type (named types
// inlined), so these tests cover the structural cases directly and the
// named/imported cases through `expandType`.

test("scalars map to a bare { type }", () => {
  assert.deepEqual(typeToJsonSchema({ kind: "scalar", type: "string" }), { type: "string" });
  assert.deepEqual(typeToJsonSchema({ kind: "scalar", type: "number" }), { type: "number" });
  assert.deepEqual(typeToJsonSchema({ kind: "scalar", type: "boolean" }), { type: "boolean" });
});

test("an enum maps to a string with an enum list", () => {
  assert.deepEqual(typeToJsonSchema({ kind: "enum", values: ["approve", "reject"] }), {
    type: "string",
    enum: ["approve", "reject"],
  });
});

test("an array maps to { type: array, items }", () => {
  assert.deepEqual(typeToJsonSchema({ kind: "array", element: { kind: "scalar", type: "string" } }), {
    type: "array",
    items: { type: "string" },
  });
});

test("a record lists required = non-optional fields in declared order, additionalProperties false", () => {
  const type: TypeExpr = {
    kind: "record",
    fields: [
      { name: "path", optional: false, type: { kind: "scalar", type: "string" } },
      { name: "note", optional: true, type: { kind: "scalar", type: "string" } },
      { name: "weight", optional: false, type: { kind: "scalar", type: "number" } },
    ],
  };
  assert.deepEqual(typeToJsonSchema(type), {
    type: "object",
    properties: {
      path: { type: "string" },
      note: { type: "string" },
      weight: { type: "number" },
    },
    required: ["path", "weight"],
    additionalProperties: false,
  });
});

test("a record with every field optional has an empty required array", () => {
  const type: TypeExpr = {
    kind: "record",
    fields: [{ name: "note", optional: true, type: { kind: "scalar", type: "string" } }],
  };
  assert.deepEqual(typeToJsonSchema(type), {
    type: "object",
    properties: { note: { type: "string" } },
    required: [],
    additionalProperties: false,
  });
});

test("nested records and arrays-of-records expand to depth", () => {
  const change: TypeExpr = {
    kind: "record",
    fields: [{ name: "path", optional: false, type: { kind: "scalar", type: "string" } }],
  };
  const review: TypeExpr = {
    kind: "record",
    fields: [
      { name: "status", optional: false, type: { kind: "enum", values: ["ok", "bad"] } },
      { name: "changes", optional: false, type: { kind: "array", element: change } },
      {
        name: "meta",
        optional: true,
        type: { kind: "record", fields: [{ name: "owner", optional: false, type: { kind: "scalar", type: "string" } }] },
      },
    ],
  };
  assert.deepEqual(typeToJsonSchema(review), {
    type: "object",
    properties: {
      status: { type: "string", enum: ["ok", "bad"] },
      changes: {
        type: "array",
        items: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
      },
      meta: {
        type: "object",
        properties: { owner: { type: "string" } },
        required: ["owner"],
        additionalProperties: false,
      },
    },
    required: ["status", "changes"],
    additionalProperties: false,
  });
});

test("named and imported types expand inline (no $ref)", () => {
  const LIB = "/ws/lib.jh";
  const MAIN = "/ws/main.jh";
  const lib = parsejaiph(["export type Point = { x: number, y: number }"].join("\n"), LIB);
  const main = parsejaiph(
    ['import "./lib.jh" as lib', "type Pair = { a: lib.Point, b: Point }", "type Point = { z: number }"].join("\n"),
    MAIN,
  );
  const world = buildTypeWorld(
    new Map([
      [LIB, { ast: lib, imports: new Map<string, string>() }],
      [MAIN, { ast: main, imports: new Map([["lib", LIB]]) }],
    ]),
  );
  const ex = expandType({ kind: "type_ref", name: "Pair" }, MAIN, world);
  assert.ok(ex.ok);
  const schema = typeToJsonSchema(ex.type);
  assert.deepEqual(schema, {
    type: "object",
    properties: {
      a: {
        type: "object",
        properties: { x: { type: "number" }, y: { type: "number" } },
        required: ["x", "y"],
        additionalProperties: false,
      },
      b: {
        type: "object",
        properties: { z: { type: "number" } },
        required: ["z"],
        additionalProperties: false,
      },
    },
    required: ["a", "b"],
    additionalProperties: false,
  });
  // No $ref anywhere in the document.
  assert.ok(!JSON.stringify(schema).includes("$ref"));
});
