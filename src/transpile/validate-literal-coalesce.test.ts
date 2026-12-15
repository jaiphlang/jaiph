// Validator behaviour for a `<path> ?? <default>` coalesce used as a record-literal
// field value, an array-literal element, and a field inside a comprehension's record
// element (optional values). The coalesce is validated like anywhere else: the source
// must be optional (rule 4), and the default assignable to its definite type (rule 5).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string): { code: string; message: string }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-lit-coalesce-val-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = [
  "type File = { path: string, owner: string? }",
  "type Repo = { files: [File], owner: string? }",
].join("\n");

function def(body: string[]): string {
  return [TYPES, "export def main(r: Repo) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
}

test("a coalesce as a record-literal field value is accepted", () => {
  assert.deepEqual(diagnose(def(['const v = { o: r.owner ?? "-" }'])), []);
});

test("a coalesce as an array-literal element is accepted", () => {
  assert.deepEqual(diagnose(def(['const v = [r.owner ?? "-"]'])), []);
});

test("a coalesce nested in a record-literal field is accepted", () => {
  assert.deepEqual(diagnose(def(['const v = { meta: { o: r.owner ?? "-" } }'])), []);
});

test("a coalesce field inside a comprehension's record element is accepted", () => {
  assert.deepEqual(diagnose(def(['const rows = [{ p: f.path, o: f.owner ?? "-" } for f in r.files]'])), []);
});

test("a default of the wrong type is E_VALIDATE", () => {
  const errs = diagnose(def(["const v = { o: r.owner ?? 5 }"]));
  assert.equal(errs.length, 1);
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, /default for "r\.owner": expected string, got number/);
});

test("a `??` on a definite (never-missing) field is E_VALIDATE", () => {
  const errs = diagnose(def(['const v = { p: r.files ?? [] }']));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE" && /never missing/.test(e.message)));
});

test("a target field declared T? takes either a coalesced or a bare optional value", () => {
  const src = [
    TYPES,
    "type Row = { path: string, owner: string? }",
    "export def main(r: Repo) {",
    '  const a: [Row] = [{ path: f.path, owner: f.owner ?? "-" } for f in r.files]',
    "  const b: [Row] = [{ path: f.path, owner: f.owner } for f in r.files]",
    "  return a",
    "}",
  ].join("\n");
  assert.deepEqual(diagnose(src), []);
});

// An optional enum's `??` default inside `${…}` only becomes text, so any string is
// accepted; where the result keeps the enum type the default must still fit it.
const ENUM_SRC = [
  'type E = "a" | "b"',
  "def f(e: E?) {",
  '  log "e is ${e ?? ""}"',
  '  return "${e ?? "none"}"',
  "}",
].join("\n");

test("an optional enum's default inside a string interpolation may be any text", () => {
  assert.deepEqual(diagnose(ENUM_SRC), []);
});

test("an optional enum's default passed to an enum parameter is E_VALIDATE", () => {
  const src = [
    'type E = "a" | "b"',
    "def g(x: E) {",
    "  return x",
    "}",
    "export def main(e: E?) {",
    '  return g(e ?? "c")',
    "}",
  ].join("\n");
  const errs = diagnose(src);
  assert.equal(errs.length, 1);
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, /default for "e": "c" is not one of "a" \| "b"/);
});

test("an optional enum's default assigned to an enum const is E_VALIDATE", () => {
  const src = ['type E = "a" | "b"', "export def main(e: E?) {", '  const x: E = e ?? "c"', "  return x", "}"].join("\n");
  const errs = diagnose(src);
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /"c" is not one of "a" \| "b"/);
});
