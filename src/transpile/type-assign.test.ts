import { test } from "node:test";
import assert from "node:assert/strict";
import type { TypeExpr } from "../prompt-schema";
import { assignable, widen, type InferType } from "./type-assign";

// One case per row of the design doc's "Assignability" table, each with a
// negative. The source is an InferType (string-literal / empty-array shapes
// included); the target is a concrete TypeExpr.

const str: TypeExpr = { kind: "scalar", type: "string" };
const num: TypeExpr = { kind: "scalar", type: "number" };
const bool: TypeExpr = { kind: "scalar", type: "boolean" };
const enumAB: TypeExpr = { kind: "enum", values: ["a", "b"] };
const enumABC: TypeExpr = { kind: "enum", values: ["a", "b", "c"] };

const litA: InferType = { kind: "string_lit", value: "a" };
const litZ: InferType = { kind: "string_lit", value: "z" };

test("scalar: same scalar assignable, different scalar not", () => {
  assert.equal(assignable(widen(str), str).ok, true);
  assert.equal(assignable(widen(num), num).ok, true);
  assert.equal(assignable(widen(bool), bool).ok, true);
  assert.equal(assignable(widen(num), str).ok, false);
  assert.equal(assignable(widen(str), num).ok, false);
});

test("string literal: into string, and into an enum that contains it", () => {
  assert.equal(assignable(litA, str).ok, true);
  assert.equal(assignable(litA, enumAB).ok, true);
  const bad = assignable(litZ, enumAB);
  assert.equal(bad.ok, false);
  assert.match((bad as { message: string }).message, /"z" is not one of "a" \| "b"/);
});

test("string literal: not into number/boolean/record/array", () => {
  assert.equal(assignable(litA, num).ok, false);
  assert.equal(assignable(litA, bool).ok, false);
  assert.equal(assignable(litA, { kind: "record", fields: [] }).ok, false);
  assert.equal(assignable(litA, { kind: "array", element: str }).ok, false);
});

test("interpolated string (scalar string) cannot fill an enum", () => {
  assert.equal(assignable(widen(str), enumAB).ok, false);
});

test("enum: into string, and into a superset enum; not into a missing-literal enum", () => {
  assert.equal(assignable(widen(enumAB), str).ok, true);
  assert.equal(assignable(widen(enumAB), enumABC).ok, true);
  const bad = assignable(widen(enumABC), enumAB);
  assert.equal(bad.ok, false);
  assert.match((bad as { message: string }).message, /"c" is not one of/);
});

test("array: element-wise; empty array fills any array type", () => {
  assert.equal(assignable({ kind: "array", element: litA }, { kind: "array", element: str }).ok, true);
  assert.equal(assignable({ kind: "array", element: litA }, { kind: "array", element: enumAB }).ok, true);
  assert.equal(assignable({ kind: "empty_array" }, { kind: "array", element: num }).ok, true);
  assert.equal(assignable({ kind: "empty_array" }, { kind: "array", element: { kind: "record", fields: [] } }).ok, true);
  assert.equal(assignable({ kind: "empty_array" }, str).ok, false);
  const bad = assignable({ kind: "array", element: widen(num) }, { kind: "array", element: str });
  assert.equal(bad.ok, false);
  assert.match((bad as { message: string }).message, /\[\]: expected string, got number/);
});

const review: TypeExpr = {
  kind: "record",
  fields: [
    { name: "status", optional: false, type: enumAB },
    { name: "changes", optional: false, type: { kind: "array", element: str } },
    { name: "note", optional: true, type: str },
  ],
};

test("record: required present, no extra, values assignable", () => {
  const good: InferType = {
    kind: "record",
    fields: [
      { name: "status", optional: false, type: litA },
      { name: "changes", optional: false, type: { kind: "empty_array" } },
    ],
  };
  assert.equal(assignable(good, review).ok, true);
});

test("record: missing required field", () => {
  const miss: InferType = { kind: "record", fields: [{ name: "status", optional: false, type: litA }] };
  const r = assignable(miss, review);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /missing required field "changes"/);
});

test("record: unexpected extra field", () => {
  const extra: InferType = {
    kind: "record",
    fields: [
      { name: "status", optional: false, type: litA },
      { name: "changes", optional: false, type: { kind: "empty_array" } },
      { name: "bogus", optional: false, type: litA },
    ],
  };
  const r = assignable(extra, review);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /unexpected field "bogus"/);
});

test("record: nested field path is named in the message", () => {
  const nested: InferType = {
    kind: "record",
    fields: [
      { name: "status", optional: false, type: litA },
      { name: "changes", optional: false, type: { kind: "array", element: widen(num) } },
    ],
  };
  const r = assignable(nested, review);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /changes\[\]: expected string, got number/);
});

test("record: a string value for a record target is rejected", () => {
  assert.equal(assignable(litA, review).ok, false);
  assert.equal(assignable(widen(str), review).ok, false);
});
