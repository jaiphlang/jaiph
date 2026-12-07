import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// Deep record field access, enum-literal checks, and whole-record-subject
// errors (typed-records design, "The record value type"). Each program declares
// a nested record type and captures it from a typed prompt, then exercises one
// access rule.

function withTempDir(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-field-path-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = [
  "type Owner = { name: string, note: string? }",
  "type Meta = { owner: Owner, tags: [string] }",
  "type Review = {",
  '  status: "approve" | "reject" | "unsure",',
  "  meta: Meta,",
  "  list: [string],",
  "  opt: Owner?,",
  "}",
];

/** A program: the shared types, `export def main` capturing a `Review`, then `body`. */
function program(root: string, body: string[]): string {
  writeFileSync(
    join(root, "m.jh"),
    [
      ...TYPES,
      "export def main() {",
      '  const r = prompt "review" returns Review',
      ...body.map((l) => `  ${l}`),
      "}",
      "",
    ].join("\n"),
  );
  return join(root, "m.jh");
}

function expectError(body: string[], re: RegExp): void {
  withTempDir((root) => {
    assert.throws(() => buildScripts(program(root, body), join(root, "out")), re);
  });
}

function expectOk(body: string[]): void {
  withTempDir((root) => {
    buildScripts(program(root, body), join(root, "out"));
  });
}

// -- item 2: deep field access ----------------------------------------------

test("unknown segment at depth 1 names the record type and its fields", () => {
  expectError(['log "${r.bogus}"'], /field "bogus" is not defined on Review for "r"; available fields: status, meta, list, opt/);
});

test("unknown segment at depth 3 names that level's type and fields", () => {
  expectError(['log "${r.meta.owner.bogus}"'], /field "bogus" is not defined on Owner for "r.meta.owner"; available fields: name, note/);
});

test("unknown field on a typed parameter names the parameter's type", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "m.jh"),
      [
        "type R = { a: string, b: string }",
        "export def main(r: R) {",
        '  log "${r.nope}"',
        "}",
        "",
      ].join("\n"),
    );
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /field "nope" is not defined on R for "r"; available fields: a, b/,
    );
  });
});

test("unknown field on an anonymous record literal says 'the record type'", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "m.jh"),
      [
        "export def main() {",
        '  const r = { a: "x", b: "y" }',
        '  log "${r.nope}"',
        "}",
        "",
      ].join("\n"),
    );
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /field "nope" is not defined on the record type for "r"; available fields: a, b/,
    );
  });
});

test("a non-length field on an array is E_VALIDATE", () => {
  expectError(['log "${r.list.x}"'], /"list" is an array; use \[index\] or \.length, not "\.x"/);
});

test("deep scalar read through required records is legal", () => {
  expectOk(['log "${r.meta.owner.name}"']);
});

// -- item 3: optional values (T?) flow; use them with ?? --------------------

test("reaching through an optional record field yields an optional value (map semantics)", () => {
  // `opt` is optional, so `r.opt.name` is `string?`; a bare use in `${…}` needs `??`.
  expectError(['log "${r.opt.name}"'], /"r\.opt\.name" is optional; write r\.opt\.name \?\? <default>/);
});

test("binding an optional record field is a slot (carries absence)", () => {
  expectOk(["const f = r.opt"]);
});

test("a bare optional record field in a string needs ??", () => {
  expectError(['log "${r.opt}"'], /"r\.opt" is optional; write r\.opt \?\? <default>/);
});

test("an optional value read through ?? is legal", () => {
  expectOk(['log "${r.opt.name ?? "anon"}"']);
  expectOk(['const m = r.opt ?? { name: "nobody", note: "n" }']);
});

// -- item 4: enum-literal checks --------------------------------------------

test("bad enum literal in an if comparison lists the allowed values", () => {
  expectError(
    ['if r.status == "bogus" {', '  log "x"', "}"],
    /enum field "r.status" allows "approve" \| "reject" \| "unsure"; got "bogus"/,
  );
});

test("bad enum literal in a match arm lists the allowed values", () => {
  expectError(
    ["const v = match r.status {", '  "bogus" => "a"', '  _ => "b"', "}"],
    /enum field "r.status" allows "approve" \| "reject" \| "unsure"; got "bogus"/,
  );
});

test("a valid enum literal in if is accepted", () => {
  expectOk(['if r.status == "approve" {', '  log "x"', "}"]);
});

test("a regex comparison on an enum field is not checked", () => {
  expectOk(["if r.status =~ /appr/ {", '  log "x"', "}"]);
});

test("a regex arm on an enum field is not checked", () => {
  expectOk(["const v = match r.status {", "  /appr/ => \"a\"", '  _ => "b"', "}"]);
});

// -- item 5: whole-record subjects ------------------------------------------

test("comparing the whole record in if is E_VALIDATE", () => {
  expectError(['if r == "x" {', '  log "y"', "}"], /compare a field of "r", not the whole record/);
});

test("matching on the whole record is E_VALIDATE", () => {
  expectError(["const v = match r {", '  "x" => "a"', '  _ => "b"', "}"], /compare a field of "r", not the whole record/);
});

// -- item 6: `const r2 = r` keeps the record type ---------------------------

test("const r2 = r keeps deep field access legal", () => {
  expectOk(["const r2 = r", 'log "${r2.meta.owner.name}"']);
});

test("const f = r.meta keeps the record field type", () => {
  expectOk(["const f = r.meta", 'log "${f.owner.name}"']);
});

test("const over a record carries the enum-field check to the copy", () => {
  expectError(
    ["const r2 = r", 'if r2.status == "bogus" {', '  log "x"', "}"],
    /enum field "r2.status" allows "approve" \| "reject" \| "unsure"; got "bogus"/,
  );
});
