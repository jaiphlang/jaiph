import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// Compile-time behaviour of typed def parameters (`def apply(r: Review, note)`,
// typed-records 7/11): each argument bound to a typed parameter is checked
// assignable at the call site, and inside the def the parameter is a record
// binding whose field access is checked.

const HEAD = [
  'type Review = { status: "approve" | "reject", changes: [string] }',
  "prompt rv(diff) = \"Review ${diff}\" returns Review",
];

function withTempDir(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-def-param-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function program(root: string, extra: string[]): string {
  writeFileSync(join(root, "m.jh"), [...HEAD, ...extra, ""].join("\n"));
  return join(root, "m.jh");
}

function expectError(extra: string[], re: RegExp): void {
  withTempDir((root) => {
    assert.throws(() => buildScripts(program(root, extra), join(root, "out")), re);
  });
}

function expectOk(extra: string[]): void {
  withTempDir((root) => {
    buildScripts(program(root, extra), join(root, "out"));
  });
}

test("a record literal argument is checked against the parameter type", () => {
  expectOk([
    "def apply(r: Review, note) {",
    '  log "${r.status}"',
    "}",
    "export def main(d) {",
    '  apply({ status: "approve", changes: [] }, "ok")',
    "}",
  ]);
});

test("a string argument for a record parameter is E_VALIDATE with the hint", () => {
  expectError(
    ["def apply(r: Review) {", '  log "${r.status}"', "}", "export def main(d) {", '  apply("hello")', "}"],
    /argument "r" of "apply" is Review, got string; text becomes a record only through a prompt or script that declares returns Review/,
  );
});

test("a wrong-shape record literal argument names the first differing field", () => {
  expectError(
    ["def apply(r: Review) {", "  log \"x\"", "}", "export def main(d) {", '  apply({ status: "nope", changes: [] })', "}"],
    /argument "r" of "apply" is not assignable to Review: status: "nope" is not one of "approve" \| "reject"/,
  );
});

test("a record binding argument is assignable to the parameter type", () => {
  expectOk([
    "def apply(r: Review) {", '  log "${r.status}"', "}",
    "export def main(d) {",
    "  const r = prompt rv(d)",
    "  apply(r)",
    "}",
  ]);
});

test("a nested typed-prompt-capture argument of a wrong shape is rejected", () => {
  expectError(
    [
      'type Other = { ok: string }',
      "prompt ov(d) = \"x\" returns Other",
      "def apply(r: Review) {", "  log \"x\"", "}",
      "export def main(d) {",
      "  const o = prompt ov(d)",
      "  apply(o)",
      "}",
    ],
    /argument "r" of "apply" is not assignable to Review/,
  );
});

test("a record argument to an untyped parameter widens (allowed)", () => {
  expectOk([
    "def widen(s) {", '  log "${s}"', "}",
    "export def main(d) {",
    "  const r = prompt rv(d)",
    "  widen(r)",
    "}",
  ]);
});

test("inside the def a typed parameter is a record binding with checked field access", () => {
  expectError(
    ["def apply(r: Review) {", '  log "${r.nope}"', "}", "export def main(d) {", "  const r = prompt rv(d)", "  apply(r)", "}"],
    /field "nope" is not defined .* for "r"; available fields: status, changes/,
  );
});

test("an enum-field comparison inside the def checks the literal", () => {
  expectError(
    [
      "def apply(r: Review) {",
      '  if r.status == "maybe" {',
      '    log "x"',
      "  }",
      "}",
      "export def main(d) {",
      "  const r = prompt rv(d)",
      "  apply(r)",
      "}",
    ],
    /"maybe"/,
  );
});

test("an async call to a typed-parameter def is checked", () => {
  expectError(
    ["def apply(r: Review) {", "  log \"x\"", "}", "export def main(d) {", '  async apply("hello")', "}"],
    /argument "r" of "apply" is Review, got string/,
  );
});

test("an alias call to an imported typed-parameter def is checked", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "lib.jh"),
      [
        'export type Review = { status: "approve" | "reject", changes: [string] }',
        "export def apply(r: Review) {",
        '  log "${r.status}"',
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "main.jh"),
      ['import "./lib.jh" as lib', "export def main(d) {", '  lib.apply("hello")', "}", ""].join("\n"),
    );
    assert.throws(
      () => buildScripts(join(root, "main.jh"), join(root, "out")),
      /argument "r" of "apply" is Review, got string/,
    );
  });
});

test("arity still reported independently of typed-argument checks", () => {
  expectError(
    ["def apply(r: Review) {", "  log \"x\"", "}", "export def main(d) {", "  apply()", "}"],
    /expects 1 argument/,
  );
});

// Item 3: a scalar-typed parameter carries its declared static type inside the def
// (it was statically typed `string` before, so a same-type assignment failed with
// "expected <T>, got string"). One case per scalar kind, plus an optional scalar.

test("a number parameter is assignable to a number const and record field", () => {
  expectOk([
    "type Out = { count: number }",
    "export def main(n: number): Out {",
    "  const m: number = n",
    "  return { count: m }",
    "}",
  ]);
});

test("a boolean parameter is a boolean, not a string", () => {
  expectOk(["export def main(b: boolean) {", "  const m: boolean = b", '  log "${m}"', "}"]);
});

test("an enum parameter keeps its enum type", () => {
  expectOk([
    'type Choice = "a" | "b"',
    "export def main(c: Choice) {",
    "  const m: Choice = c",
    '  log "${m}"',
    "}",
  ]);
});

test("an array parameter keeps its array type", () => {
  expectOk(["export def main(xs: [string]) {", "  const m: [string] = xs", '  log "${m}"', "}"]);
});

test("a typed def can return a scalar parameter in a record", () => {
  expectOk([
    "type Out = { count: number }",
    "def f(n: number): Out {",
    "  return { count: n }",
    "}",
    "export def main(n: number): Out {",
    "  return f(n)",
    "}",
  ]);
});

test("a number parameter is not assignable to a string const (the type is enforced)", () => {
  expectError(
    ["export def main(n: number) {", "  const m: string = n", '  log "${m}"', "}"],
    /"m" is not assignable to string: expected string, got number/,
  );
});

test("an optional scalar parameter needs ?? before use", () => {
  expectError(
    ["export def main(n: number?) {", "  const m: number = n", '  log "${m}"', "}"],
    /"n" is optional; write n \?\? <default>/,
  );
});

test("an optional scalar parameter is usable with ??", () => {
  expectOk(["export def main(n: number?) {", "  const m: number = n ?? 0", '  log "${m}"', "}"]);
});

// --- Parameter defaults (`name: T = default`) -------------------------------

test("a default assignable to its type compiles; inside the body the parameter is definite", () => {
  expectOk([
    'def greet(name: string = "world") {',
    '  const n: string = name',
    '  log "${n}"',
    "}",
    "export def main() {",
    "  greet()",
    "}",
  ]);
});

test("a default of the wrong type is E_VALIDATE", () => {
  expectError(
    ['export def main(n: number = "x") {', '  log "${n}"', "}"],
    /parameter "n" default is not assignable to number: expected number, got string/,
  );
});

test("a non-const name as a default is E_VALIDATE", () => {
  expectError(
    ['export def main(name: string = nope) {', '  log "${name}"', "}"],
    /parameter "name" default: unknown name "nope"/,
  );
});

test("a module-level const name is a valid default", () => {
  expectOk([
    'const fallback = "anon"',
    'def greet(name: string = fallback) {',
    '  log "${name}"',
    "}",
    "export def main() {",
    "  greet()",
    "}",
  ]);
});

test("arity counts only required parameters: a defaulted trailing argument may be omitted", () => {
  expectOk([
    'def greet(a, name: string = "world") {',
    '  log "${a}${name}"',
    "}",
    "export def main() {",
    '  greet("x")',
    "}",
  ]);
});

test("too many arguments is still an error even with a defaulted parameter", () => {
  expectError(
    [
      'def greet(name: string = "world") {',
      '  log "${name}"',
      "}",
      "export def main() {",
      '  greet("a", "b")',
      "}",
    ],
    /def "greet" expects 0 to 1 argument\(s\).*but got 2/,
  );
});

test("a T? argument into a defaulted slot compiles; into a required slot it still needs ??", () => {
  expectOk([
    'def greet(name: string = "world") {',
    '  log "${name}"',
    "}",
    "export def main(who: string?) {",
    "  greet(who)",
    "}",
  ]);
  expectError(
    [
      'def takes(name: string) {',
      '  log "${name}"',
      "}",
      "export def main(who: string?) {",
      "  takes(who)",
      "}",
    ],
    /"who" is optional; write who \?\? <default>/,
  );
});
