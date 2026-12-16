// Validator behaviour for compound conditions: a call subject is typed by its
// callee's static return type (boolean / number / string / enum / record / array,
// untyped = string), a `T?` return needs `?? <default>`, a call on the right of an
// ordering operator must return `number`, each side of `&&` / `||` / `!( … )` is
// checked, and a comprehension filter sees the loop variable in every part.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(files: Record<string, string>): { code: string; message: string }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-cond-val-"));
  try {
    for (const [name, src] of Object.entries(files)) writeFileSync(join(root, name), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const PRELUDE = [
  "type F = { path: string, src: boolean, n: number }",
  "type Color = \"red\" | \"blue\"",
  "def is_src(f: F): boolean {",
  "  return f.src",
  "}",
  "def size(f: F): number {",
  "  return f.n",
  "}",
  "def label(f: F): string {",
  "  return f.path",
  "}",
  "def color(c: Color): Color {",
  "  return c",
  "}",
  "def whole(f: F): F {",
  "  return f",
  "}",
  "def paths(fs: [F]): [string] {",
  "  return [x.path for x in fs]",
  "}",
  "def pick(f: F): string? {",
  "  return f.path",
  "}",
  "type O = { m: number? }",
  "def maybe_n(f: F): number? {",
  "  return f.n",
  "}",
  "def untyped(x) {",
  '  return "${x}"',
  "}",
  "script sh = 'echo hi'",
];

function program(body: string[]): string {
  return [...PRELUDE, "export def main(f: F, fs: [F], c: Color, s: string, o: O) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
}

function check(cond: string): { code: string; message: string }[] {
  return diagnose({ "flow.jh": program([`if ${cond} {`, '  log "x"', "}"]) });
}

function ok(cond: string): void {
  assert.deepEqual(check(cond), [], cond);
}

function oneError(cond: string, re: RegExp): void {
  const errs = check(cond);
  assert.equal(errs.length, 1, `${cond}: ${JSON.stringify(errs)}`);
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, re);
}

test("boolean call subject: == true / == false / != are valid", () => {
  ok("is_src(f) == true");
  ok("is_src(f) == false");
  ok("is_src(f) != true");
});

test("boolean call subject: a string, number, ordering, or regex comparison is E_VALIDATE", () => {
  oneError('is_src(f) == "true"', /"is_src\(f\)" is a boolean; compare it with true or false, not a string: is_src\(f\) == true/);
  oneError("is_src(f) < 3", /"is_src\(f\)" is a boolean; < compares numbers/);
  oneError("is_src(f) == 1", /"is_src\(f\)" is a boolean; == with a number compares numbers/);
});

test("number call subject: numeric operators are valid; string / boolean operands are E_VALIDATE", () => {
  ok("size(f) > 3");
  ok("size(f) <= 0.5");
  ok("size(f) == 7");
  ok("size(f) != -1");
  oneError('size(f) == "3"', /"size\(f\)" is a number; compare it with a number, not a string/);
  oneError("size(f) == true", /"size\(f\)" is a number; == true compares booleans/);
});

test("string call subject: string and regex operators are valid; numeric / boolean are E_VALIDATE", () => {
  ok('label(f) == "a.ts"');
  ok("label(f) =~ /\\.ts$/");
  ok("label(f) !~ /x/");
  oneError("label(f) < 3", /"label\(f\)" is a string; < compares numbers/);
  oneError("label(f) == true", /"label\(f\)" is a string; == true compares booleans/);
});

test("an untyped def or script call is a string", () => {
  ok('untyped(s) == "x"');
  ok('sh() =~ /hi/');
  oneError("untyped(s) > 1", /"untyped\(s\)" is a string; > compares numbers/);
  oneError("sh() == true", /"sh\(\)" is a string; == true compares booleans/);
});

test("enum call subject: enum literals are checked", () => {
  ok('color(c) == "red"');
  ok('color(c) != "blue"');
  oneError('color(c) == "pink"', /enum field "color\(c\)" allows "red" \| "blue"; got "pink"/);
});

test("record or array call subject is E_VALIDATE (compare a field)", () => {
  oneError('whole(f) == "x"', /compare a field of "whole\(f\)", not the whole record/);
  oneError('paths(fs) == "x"', /compare a field of "paths\(fs\)", not the whole record/);
});

test("an optional call return needs ?? <default>; a definite one rejects it", () => {
  oneError('pick(f) == "a"', /"pick\(f\)" is optional; write pick\(f\) \?\? <default>/);
  ok('pick(f) ?? "none" == "a"');
  oneError("pick(f) ?? 3 == \"a\"", /default for "pick\(f\)": /);
  oneError('label(f) ?? "x" == "a"', /"label\(f\)" is never missing; remove \?\? and its default/);
});

test("an optional number on the right of an ordering operator hints at swapping sides, not ?? on the right", () => {
  // `??` is not part of the operand grammar, so `write x ?? <default>` would not parse there.
  oneError("f.n < maybe_n(f)", /^"maybe_n\(f\)" is optional, and \?\? is not allowed on the right of <; swap the sides: maybe_n\(f\) \?\? <default> > …$/);
  oneError("f.n >= o.m", /^"o\.m" is optional, and \?\? is not allowed on the right of >=; swap the sides: o\.m \?\? <default> <= …$/);
  ok("maybe_n(f) ?? 0 > f.n");
  ok("o.m ?? 0 <= f.n");
});

test("a call on the right of an ordering operator must return number", () => {
  ok("f.n < size(f)");
  oneError("f.n < label(f)", /"label\(f\)" is a string; < compares numbers/);
  oneError("f.n < is_src(f)", /"is_src\(f\)" is a boolean; < compares numbers/);
});

test("a call in a condition is validated like a call statement", () => {
  oneError('nope(f) == "x"', /unknown local def or script reference "nope"/);
  oneError("is_src() == true", /def "is_src" expects 1 argument\(s\) \(f\), but got 0/);
  oneError("is_src(zz) == true", /zz/);
});

test("every side of && / || / !( … ) is checked", () => {
  ok('is_src(f) == true && (size(f) > 1 || !(label(f) == "x"))');
  oneError('is_src(f) == true && size(f) == "1"', /"size\(f\)" is a number; compare it with a number, not a string/);
  oneError('s == "x" || !(is_src(f) < 1)', /"is_src\(f\)" is a boolean; < compares numbers/);
});

test("imported alias.name and nested def calls are typed by their declared return", () => {
  const lib = ["export def flag(x): boolean {", "  const t: { ok: boolean } = { ok: true }", "  return t.ok", "}"].join("\n");
  const flow = [
    'import "lib.jh" as lib',
    "export def main(s: string) {",
    "  def near(x): number {",
    "    const t: { n: number } = { n: 1 }",
    "    return t.n",
    "  }",
    "  if lib.flag(s) == true && near(s) >= 1 {",
    '    log "x"',
    "  }",
    '  if lib.flag(s) == "yes" {',
    '    log "y"',
    "  }",
    "}",
  ].join("\n");
  const errs = diagnose({ "flow.jh": flow, "lib.jh": lib });
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.match(errs[0]!.message, /"lib\.flag\(s\)" is a boolean; compare it with true or false/);
});

test("a comprehension filter: && with the loop variable in every part, calls typed", () => {
  const body = ['const out = [x.path for x in fs if is_src(x) == true && x.n > 1 && size(x) >= x.n]', 'log "${out.join(",")}"'];
  assert.deepEqual(diagnose({ "flow.jh": program(body) }), []);
  const bad = diagnose({ "flow.jh": program(['const out = [x.path for x in fs if is_src(x) == true && x.path < 1]']) });
  assert.equal(bad.length, 1, JSON.stringify(bad));
  assert.match(bad[0]!.message, /"x\.path" is a string; < compares numbers/);
  const badCall = diagnose({ "flow.jh": program(['const out = [x.path for x in fs if x.n > 0 || is_src(x) == "y"]']) });
  assert.equal(badCall.length, 1, JSON.stringify(badCall));
  assert.match(badCall[0]!.message, /"is_src\(x\)" is a boolean; compare it with true or false/);
});
