// Validator behaviour for list comprehensions: the result type `[T]`, a bare `T?`
// element without `??`, a non-array source, an optional source without `?? []`,
// and the loop variable's scope (not visible after the comprehension).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string): { code: string; message: string }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-comp-val-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = [
  'type File = { path: string, kind: string, owner: string? }',
  'type Repo = { files: [File] }',
].join("\n");

function def(body: string[]): string {
  return [TYPES, "export def main(r: Repo) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
}

test("a valid comprehension produces no diagnostics", () => {
  const errs = diagnose(def(['const names: [string] = [f.path for f in r.files]']));
  assert.deepEqual(errs, []);
});

test("result type `[T]` is checked against an annotation", () => {
  const errs = diagnose(def(['const names: [number] = [f.path for f in r.files]']));
  assert.equal(errs.length, 1);
  assert.equal(errs[0]!.code, "E_VALIDATE");
});

test("a bare T? element without ?? is E_VALIDATE", () => {
  const errs = diagnose(def(['const owners = [f.owner for f in r.files]']));
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /"f\.owner" is optional; write f\.owner \?\? <default>/);
});

test("a coalesced T? element is accepted", () => {
  const errs = diagnose(def(['const owners = [f.owner ?? "-" for f in r.files]']));
  assert.deepEqual(errs, []);
});

test("a non-array source is E_VALIDATE", () => {
  const errs = diagnose(def(['const bad = [c for c in r]']));
  assert.equal(errs.length, 1);
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, /record|not an array|iterate/);
});

test("an optional array source without ?? [] is E_VALIDATE", () => {
  const src = [
    "type R2 = { files: [string]? }",
    "export def main(r: R2) {",
    "  const names = [f for f in r.files]",
    "}",
  ].join("\n");
  const errs = diagnose(src);
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /optional/);
});

test("an optional array source with ?? [] is accepted", () => {
  const src = [
    "type R2 = { files: [string]? }",
    "export def main(r: R2) {",
    "  const names = [f for f in r.files ?? []]",
    "}",
  ].join("\n");
  assert.deepEqual(diagnose(src), []);
});

test("the loop variable is not visible after the comprehension", () => {
  const errs = diagnose(def(['const names = [f.path for f in r.files]', 'const leak = "${f.path}"']));
  assert.ok(errs.length >= 1, "expected an unknown-identifier diagnostic for f after the comprehension");
  assert.ok(errs.some((e) => /f/.test(e.message)));
});

test("the filter can reference the loop variable's fields", () => {
  const errs = diagnose(def(['const src = [f.path for f in r.files if f.kind == "src"]']));
  assert.deepEqual(errs, []);
});

test("a comprehension as a call argument validates its internals", () => {
  const src = [
    TYPES,
    'script show = \'echo "$1"\'',
    "export def main(r: Repo) {",
    "  show([f.missing for f in r.files])",
    "}",
  ].join("\n");
  const errs = diagnose(src);
  assert.ok(errs.length >= 1, "expected a field diagnostic for f.missing in the call-argument comprehension");
});

// A `${[ … ].join(sep)}` comprehension interpolation is type-checked exactly like a
// bracket comprehension in every string position — `log`, `const`, and a single-line
// `prompt` body all run the same check.

test("a valid `${[ … ].join(sep)}` comprehension interpolation produces no diagnostics", () => {
  assert.deepEqual(diagnose(def(['log "paths: ${[f.path for f in r.files].join(", ")}"'])), []);
});

test("a bad source in a log-string comprehension interpolation is E_VALIDATE", () => {
  const errs = diagnose(def(['log "x=${[f.path for f in nope].join(", ")}"']));
  assert.ok(errs.length >= 1, "expected an unknown-source diagnostic");
  assert.ok(errs.some((e) => /nope/.test(e.message)));
});

test("a bad field in a const-string comprehension interpolation is E_VALIDATE", () => {
  const errs = diagnose(def(['const s = "${[f.missing for f in r.files].join(", ")}"']));
  assert.ok(errs.length >= 1, "expected a field diagnostic for f.missing");
});

test("a bad source in a single-line prompt comprehension interpolation is E_VALIDATE", () => {
  const errs = diagnose(def(['const out = prompt "x=${[f.path for f in nope].join(", ")}"']));
  assert.ok(errs.length >= 1, "expected an unknown-source diagnostic in the prompt body");
  assert.ok(errs.some((e) => /nope/.test(e.message)));
});

test("an unknown bare-name join separator is E_VALIDATE", () => {
  const errs = diagnose(def(['log "${[f.path for f in r.files].join(sep)}"']));
  assert.ok(errs.length >= 1, "expected an unknown join-separator diagnostic");
  assert.ok(errs.some((e) => /sep/.test(e.message)));
});
