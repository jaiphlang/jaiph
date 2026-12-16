import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// Compile-time behaviour of a typed def (`def name(params): T`, typed-records
// 6/11): every `return` is checked assignable to T (including a `return` inside
// `catch` / `recover`), the body must definitely return, and a caller binds a
// value of type T so cross-module field access is checked.

const HEAD = [
  'type Review = { status: "approve" | "reject", note: string }',
  "prompt rv(diff) = \"Review ${diff}\" returns Review",
];

function withTempDir(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-def-return-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A single-module program: HEAD decls, then the raw `extra` lines (defs etc.). */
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

test("a typed prompt capture returned is assignable", () => {
  expectOk(["export def main(d): Review {", "  const r = prompt rv(d)", "  return r", "}"]);
});

test("a record literal return is checked against T", () => {
  expectOk(['export def main(d): Review {', '  return { status: "reject", note: "x" }', "}"]);
});

test("string return gets the text-becomes-a-record hint", () => {
  expectError(
    ['export def main(d): Review {', '  return "nope"', "}"],
    /def "main" returns Review, got string; text becomes a record only through a prompt or script that declares returns Review/,
  );
});

test("wrong-shape record return names the first differing field", () => {
  expectError(
    ['export def main(d): Review {', '  return { status: "reject", note: 1 }', "}"],
    /def "main" returns Review: note: expected string, got number/,
  );
});

test("return inside catch is checked against T", () => {
  expectError(
    [
      "script load = 'cat x'",
      "export def main(d): Review {",
      "  const r = prompt rv(d)",
      '  load() catch (e) { return "bad" }',
      "  return r",
      "}",
    ],
    /def "main" returns Review, got string/,
  );
});

test("missing return on one if branch is E_VALIDATE at the def line", () => {
  expectError(
    [
      'export def main(d): Review {',
      '  if d == "x" {',
      "    return { status: \"reject\", note: \"a\" }",
      "  }",
      "}",
    ],
    /def "main" declares : Review but can finish without returning one/,
  );
});

test("missing return on an optional def keeps the ? in the message", () => {
  expectError(
    [
      'export def main(d): Review? {',
      '  if d == "x" {',
      "    return { status: \"reject\", note: \"a\" }",
      "  }",
      "}",
    ],
    /def "main" declares : Review\? but can finish without returning one/,
  );
});

test("a duplicate field name in a record type is E_PARSE at the second occurrence", () => {
  expectError(['type R = { a: string, a: number }'], /E_PARSE.*duplicate field "a" in record type/);
  expectError(['def f(r: { a: string, a: number }) {', "}"], /duplicate field "a" in record type/);
  expectError(['prompt p2(x) = "x ${x}" returns { a: string, a: string }'], /duplicate field "a" in record type/);
});

test("both if/else branches returning satisfies definite return", () => {
  expectOk([
    'export def main(d): Review {',
    '  if d == "x" {',
    '    return { status: "reject", note: "a" }',
    "  } else {",
    '    return { status: "approve", note: "b" }',
    "  }",
    "}",
  ]);
});

test("fail is a terminating step for definite return", () => {
  expectOk(['export def main(d): Review {', '  fail "no review"', "}"]);
});

test("unknown return type is E_VALIDATE", () => {
  expectError(['export def main(d): Nope {', "  return r", "}"], /Nope/);
});

test("cross-module typed def call: valid field access", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "lib.jh"),
      [
        'type Review = { status: "approve" | "reject", note: string }',
        "export def review(d): Review {",
        '  return { status: "reject", note: "x" }',
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "main.jh"),
      [
        'import "./lib.jh" as lib',
        "export def main(d) {",
        "  const a = lib.review(d)",
        '  log "${a.status}: ${a.note}"',
        "}",
        "",
      ].join("\n"),
    );
    buildScripts(join(root, "main.jh"), join(root, "out"));
  });
});

test("cross-module typed def call: unknown field is rejected", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "lib.jh"),
      [
        'type Review = { status: "approve" | "reject", note: string }',
        "export def review(d): Review {",
        '  return { status: "reject", note: "x" }',
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "main.jh"),
      [
        'import "./lib.jh" as lib',
        "export def main(d) {",
        "  const a = lib.review(d)",
        '  log "${a.missing}"',
        "}",
        "",
      ].join("\n"),
    );
    assert.throws(() => buildScripts(join(root, "main.jh"), join(root, "out")), /missing/);
  });
});
