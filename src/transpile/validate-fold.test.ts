// Validator behaviour for the postfix `fold`: a `T?` accumulator, a wrong-type
// starting value, a body path without `return`, a `return` of the wrong type,
// `async` in the body, `acc` / `x` used after the fold, a non-array source, an
// optional source without `?? []`, and a nested fold.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string): { code: string; message: string }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-fold-val-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = [
  "type Chunk = { text: string }",
  "type Repo = { chunks: [Chunk], maybe: [Chunk]? }",
].join("\n");

function def(body: string[]): string {
  return [TYPES, "export def main(r: Repo) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
}

test("a valid string fold produces no diagnostics", () => {
  const errs = diagnose(def([
    'const summary = r.chunks fold (acc: string = "", c) {',
    '  return "${acc}${c.text}"',
    "}",
    "return summary",
  ]));
  assert.deepEqual(errs, []);
});

test("a T? accumulator is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const summary = r.chunks fold (acc: string? = "", c) { return acc }',
    "return summary",
  ]));
  assert.equal(errs.length, 1);
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, /accumulator type cannot be optional/);
});

test("a starting value of the wrong type is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const first = r.chunks fold (acc: Chunk = "", c) { return c }',
    'return "${first.text}"',
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE" && /starting value is not assignable/.test(e.message)));
});

test("a body path without return is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const summary = r.chunks fold (acc: string = "", c) { log "hi" }',
    "return summary",
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE" && /must return the next accumulator/.test(e.message)));
});

test("a return of the wrong type is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const n = r.chunks fold (acc: number = 0, c) { return "hi" }',
    'return "${n}"',
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE" && /fold return is not assignable/.test(e.message)));
});

test("async in the body is E_VALIDATE", () => {
  const errs = diagnose([
    TYPES,
    "script load = 'printf x'",
    "export def main(r: Repo) {",
    '  const summary = r.chunks fold (acc: string = "", c) {',
    "    const y = async load(c.text)",
    "    return acc",
    "  }",
    "  return summary",
    "}",
  ].join("\n"));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE" && /async is not supported in a fold body/.test(e.message)));
});

test("acc used after the fold is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const summary = r.chunks fold (acc: string = "", c) { return acc }',
    'return "${acc}"',
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE"));
});

test("x used after the fold is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const summary = r.chunks fold (acc: string = "", c) { return acc }',
    'return "${c}"',
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE"));
});

test("a non-array source is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const s = "text"',
    'const summary = s fold (acc: string = "", c) { return acc }',
    "return summary",
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE"));
});

test("an optional source without ?? [] is E_VALIDATE", () => {
  const errs = diagnose(def([
    'const summary = r.maybe fold (acc: string = "", c) { return acc }',
    "return summary",
  ]));
  assert.ok(errs.some((e) => e.code === "E_VALIDATE"));
});

test("an optional source coalesced with ?? [] is valid", () => {
  const errs = diagnose(def([
    'const summary = r.maybe ?? [] fold (acc: string = "", c) { return "${acc}${c.text}" }',
    "return summary",
  ]));
  assert.deepEqual(errs, []);
});

test("a nested fold reading the outer acc and element is valid", () => {
  const errs = diagnose([
    "type Group = { items: [string] }",
    "type Doc = { groups: [Group] }",
    "export def main(d: Doc) {",
    '  const out = d.groups fold (acc: string = "", g) {',
    '    const inner = g.items fold (acc2: string = acc, it) { return "${acc2}${it}" }',
    "    return inner",
    "  }",
    "  return out",
    "}",
  ].join("\n"));
  assert.deepEqual(errs, []);
});
