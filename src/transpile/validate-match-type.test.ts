import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// A `match` used as a value has the common type of its arms: typed-call arms of
// one record type make the match that record (a typed def may `return match …`,
// a `const` bound from it has fields, and it fills a typed parameter). Arms of
// different record shapes, or a record next to a string, are E_VALIDATE naming
// the arm; a `fail` arm does not count; all-string arms stay a string.

const HEAD = [
  'type Usage = { backend: "claude" | "cursor", logged_in: boolean }',
  'type Other = { id: string }',
  `script read_claude = 'echo "{\\"backend\\":\\"claude\\",\\"logged_in\\":true}"' returns Usage`,
  `script read_cursor = 'echo "{\\"backend\\":\\"cursor\\",\\"logged_in\\":false}"' returns Usage`,
  `script read_other = 'echo "{\\"id\\":\\"x\\"}"' returns Other`,
];

function build(extra: string[]): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-match-type-"));
  try {
    writeFileSync(join(root, "m.jh"), [...HEAD, ...extra, ""].join("\n"));
    buildScripts(join(root, "m.jh"), join(root, "out"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const expectOk = (extra: string[]): void => build(extra);
const expectError = (extra: string[], re: RegExp): void => assert.throws(() => build(extra), re);

test("a typed def returns a match whose arms call scripts of its record type", () => {
  expectOk([
    'export def usage(backend: "claude" | "cursor"): Usage {',
    "  return match backend {",
    '    "claude" => read_claude()',
    "    _ => read_cursor()",
    "  }",
    "}",
  ]);
});

test("a const bound from a typed match has the record's fields and fills a typed parameter", () => {
  const body = (field: string): string[] => [
    "def show(u: Usage) {",
    '  return "${u.backend}"',
    "}",
    "export def main(b: string) {",
    '  const r = match b { "claude" => read_claude(), _ => read_cursor() }',
    "  show(r)",
    `  return "\${r.${field}}"`,
    "}",
  ];
  expectOk(body("backend"));
  expectError(body("nope"), /nope/);
});

test("name and field-path arms of the record type count", () => {
  expectOk([
    "export def main(b: string): Usage {",
    "  const c = read_claude()",
    "  const w = { u: read_cursor() }",
    '  return match b { "claude" => c, _ => w.u }',
    "}",
  ]);
});

test("arms of two different record types are E_VALIDATE naming the arm", () => {
  expectError(
    [
      "export def main(b: string) {",
      '  const r = match b { "claude" => read_claude(), _ => read_other() }',
      "}",
    ],
    /E_VALIDATE match arms have no common type: arm `_ => read_other\(\)` does not fit the type of arm `"claude" => read_claude\(\)`/,
  );
});

test("a record arm next to a string arm is E_VALIDATE naming the arm", () => {
  expectError(
    [
      "export def main(b: string) {",
      '  return match b { "claude" => read_claude(), _ => "none" }',
      "}",
    ],
    /match arms have no common type: arm `_ => "none"` does not fit the type of arm `"claude" => read_claude\(\)`: expected an object, got string/,
  );
});

test("a fail arm next to typed arms is allowed", () => {
  expectOk([
    'export def usage(backend: string): Usage {',
    "  return match backend {",
    '    "claude" => read_claude()',
    '    "cursor" => read_cursor()',
    '    _ => fail "unknown backend"',
    "  }",
    "}",
  ]);
});

test("a match whose arms are all strings stays a string", () => {
  expectOk([
    "export def main(b: string) {",
    '  const m = match b { "a" => "x", _ => "${b}" }',
    '  return "${m}"',
    "}",
  ]);
  expectError(
    ["export def main(b: string): Usage {", '  return match b { "a" => "x", _ => "y" }', "}"],
    /def "main" returns Usage, got string/,
  );
});

test("number / boolean arms type the match; mixing one with a string arm is E_VALIDATE", () => {
  const body = (other: string): string[] => [
    "def id(x: number): number {",
    "  return x",
    "}",
    "export def main(n: number, b: string): number {",
    `  const v = match b { "a" => id(n), _ => ${other} }`,
    "  return v",
    "}",
  ];
  expectOk(body("n"));
  expectError(body('"none"'), /match arms have no common type: arm `_ => "none"` does not fit the type of arm `"a" => id\(…\)`: expected number, got string/);
});

test("a const bound from a typed def's number / boolean return is that scalar type", () => {
  expectOk([
    "def count(): number {",
    "  const n: number = 3",
    "  return n",
    "}",
    "def flag(x: boolean): boolean {",
    "  return x",
    "}",
    "type C = { n: number, ok: boolean }",
    "export def main(): C {",
    "  const n = count()",
    "  const ok = flag(true)",
    "  return { n: n, ok: ok }",
    "}",
  ]);
});
