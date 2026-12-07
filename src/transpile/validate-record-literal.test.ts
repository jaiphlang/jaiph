// Validator behaviour for record / array literals and annotated consts
// (typed-records 5/11): assignability of a literal / value against a declared
// type, enum fields, extra / missing fields, nested paths, and the
// unannotated-then-annotated flow.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string): { code: string; message: string; line: number; col: number }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-reclit-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message, line: e.line, col: e.col }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const REVIEW = [
  'type Change = { path: string, note: string? }',
  'type Review = { status: "approve" | "reject" | "unsure", changes: [Change] }',
].join("\n");

test("annotated const: a valid literal is accepted", () => {
  const errors = diagnose([
    REVIEW,
    "export def main(file) {",
    '  const r: Review = { status: "approve", changes: [{ path: file, note: "ok" }] }',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.deepEqual(errors, []);
});

test("annotated const: a string value for a record type carries the record hint", () => {
  const errors = diagnose([
    REVIEW,
    "export def main() {",
    '  const r: Review = "hello"',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.code, "E_VALIDATE");
  assert.match(
    errors[0]!.message,
    /"r" is Review, got string; text becomes a record only through a prompt or script that declares returns Review/,
  );
});

test("annotated const: an extra field is rejected", () => {
  const errors = diagnose([
    REVIEW,
    "export def main() {",
    '  const r: Review = { status: "approve", changes: [], extra: "x" }',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /unexpected field "extra"/);
});

test("annotated const: a missing required field is rejected", () => {
  const errors = diagnose([
    REVIEW,
    "export def main() {",
    '  const r: Review = { status: "approve" }',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /missing required field "changes"/);
});

test("annotated const: a nested bad value names the field path", () => {
  const errors = diagnose([
    'type Change = { path: string, note: string? }',
    'type Review = { status: "approve" | "reject", changes: [Change] }',
    "export def main() {",
    '  const r: Review = { status: "approve", changes: [{ path: "a" }, { path: "b", note: 1 }] }',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /changes\[1\]\.note: expected string, got number/);
});

test("enum field: an interpolated string cannot fill an enum", () => {
  const errors = diagnose([
    'type R = { s: "a" | "b" }',
    "export def main(x) {",
    '  const r: R = { s: "${x}" }',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /s: expected one of "a" \| "b", got string/);
});

test("enum field: a string-literal that is not in the enum is rejected", () => {
  const errors = diagnose([
    'type R = { s: "a" | "b" }',
    "export def main() {",
    '  const r: R = { s: "c" }',
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /"c" is not one of "a" \| "b"/);
});

test("unannotated literal keeps string-literal fields; later usable in an enum position", () => {
  const errors = diagnose([
    'type Review = { status: "approve" | "reject" }',
    "export def main() {",
    '  const r = { status: "approve" }',
    "  const r2: Review = r",
    '  log "${r2}"',
    "}",
  ].join("\n"));
  assert.deepEqual(errors, []);
});

test("unannotated top-level empty array is rejected with an annotate hint", () => {
  const errors = diagnose([
    "export def main() {",
    "  const xs = []",
    '  log "${xs}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /annotate it: const xs: \[string\] = \[\]/);
});

test("array literal with no common element type is rejected", () => {
  const errors = diagnose([
    "export def main() {",
    '  const xs = ["a", 1]',
    '  log "${xs}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /no common type/);
});

test("untyped call into a record field is rejected under an annotation", () => {
  const errors = diagnose([
    "type R = { a: string }",
    "def mk() {",
    '  return "x"',
    "}",
    "type Wrap = { inner: R }",
    "export def main() {",
    "  const r: Wrap = { inner: mk() }",
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  // An untyped def produces a string, not the record `R` the field declares.
  assert.match(errors[0]!.message, /inner: expected an object, got string/);
});

test("unknown identifier in a record literal field is rejected", () => {
  const errors = diagnose([
    "export def main() {",
    "  const r = { a: missing }",
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /unknown identifier "missing"/);
});

test("an async field has the callee's return type and is checked against the annotation", () => {
  const errors = diagnose([
    "type R = { v: string }",
    "type Pair = { a: R, b: R }",
    "def mk(): R {",
    '  return { v: "x" }',
    "}",
    "export def main() {",
    "  const p: Pair = { a: async mk(), b: async mk() }",
    '  log "${p}"',
    "}",
  ].join("\n"));
  // Each async field is typed as the callee's return record `R`, so the literal
  // satisfies `Pair` exactly as a sequential `mk()` field would.
  assert.deepEqual(errors, []);
});

test("an async field whose type does not match the annotation is rejected", () => {
  const errors = diagnose([
    "type R = { v: string }",
    "type Pair = { a: string }",
    "def mk(): R {",
    '  return { v: "x" }',
    "}",
    "export def main() {",
    "  const p: Pair = { a: async mk() }",
    '  log "${p}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  // `a` is the record `R`, not the declared `string`.
  assert.match(errors[0]!.message, /a: expected string/);
});

test("an async field calling an unknown def is rejected", () => {
  const errors = diagnose([
    "export def main() {",
    "  const r = { a: async nope() }",
    '  log "${r}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /nope/);
});
