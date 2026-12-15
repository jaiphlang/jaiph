import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// Compile-time behaviour of a typed script (`script … returns T`, typed-records
// 4/11): a `const c = load()` gets the script's record type so `c.field` is
// checked; a typed script cannot feed a pipeline as producer or middle stage;
// its `returns` reference resolves across modules.

const CONFIG = "type Config = { name: string, port: number }";

function withTempDir(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-script-returns-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A program with a typed `load` script, `export def main`, then `body`. */
function program(root: string, body: string[], extra: string[] = []): string {
  writeFileSync(
    join(root, "m.jh"),
    [
      CONFIG,
      "script load = 'cat config.json' returns Config",
      ...extra,
      "export def main() {",
      ...body.map((l) => `  ${l}`),
      "}",
      "",
    ].join("\n"),
  );
  return join(root, "m.jh");
}

function expectError(body: string[], re: RegExp, extra: string[] = []): void {
  withTempDir((root) => {
    assert.throws(() => buildScripts(program(root, body, extra), join(root, "out")), re);
  });
}

function expectOk(body: string[], extra: string[] = []): void {
  withTempDir((root) => {
    buildScripts(program(root, body, extra), join(root, "out"));
  });
}

test("field access on a typed script result is checked", () => {
  expectOk(["const c = load()", 'log "${c.name} on ${c.port}"']);
});

test("an unknown field on a typed script result is rejected", () => {
  expectError(
    ["const c = load()", 'log "${c.bogus}"'],
    /field "bogus" is not defined on Config for "c"; available fields: name, port/,
  );
});

test("async load() is record-typed too", () => {
  expectOk(["const h = async load()", 'log "${h.port}"']);
});

test("a typed script cannot be a pipeline producer", () => {
  expectError(
    ['stdin load() -> sink()'],
    /script "load" returns Config; it cannot feed a pipeline/,
    ["script sink = 'cat'"],
  );
});

test("a typed script cannot be a non-final pipeline stage", () => {
  expectError(
    ['stdin gen() -> load() -> sink()'],
    /script "load" returns Config; it cannot feed a pipeline/,
    ["script gen = 'echo hi'", "script sink = 'cat'"],
  );
});

test("a typed script is allowed as the final pipeline stage", () => {
  expectOk(
    ["const c = stdin gen() -> load()", 'log "${c.name}"'],
    ["script gen = 'echo hi'"],
  );
});

test("the returns record type resolves across modules (import script returns lib.Config)", () => {
  withTempDir((root) => {
    writeFileSync(join(root, "lib.jh"), ["export type Config = { name: string, port: number }", ""].join("\n"));
    writeFileSync(join(root, "load.py"), "print('{}')\n");
    writeFileSync(
      join(root, "m.jh"),
      [
        'import "./lib.jh" as lib',
        'import script "./load.py" as load returns lib.Config',
        "export def main() {",
        "  const c = load()",
        '  log "${c.port}"',
        "}",
        "",
      ].join("\n"),
    );
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("an unknown field through an imported-type script result is rejected", () => {
  withTempDir((root) => {
    writeFileSync(join(root, "lib.jh"), ["export type Config = { name: string, port: number }", ""].join("\n"));
    writeFileSync(join(root, "load.py"), "print('{}')\n");
    writeFileSync(
      join(root, "m.jh"),
      [
        'import "./lib.jh" as lib',
        'import script "./load.py" as load returns lib.Config',
        "export def main() {",
        "  const c = load()",
        '  log "${c.bogus}"',
        "}",
        "",
      ].join("\n"),
    );
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /field "bogus" is not defined on Config for "c"; available fields: name, port/,
    );
  });
});

test("a returns referencing an unknown type is E_VALIDATE at the declaration", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "m.jh"),
      ["script load = 'cat x' returns Nope", "export def main() {", "  load()", "}", ""].join("\n"),
    );
    assert.throws(() => buildScripts(join(root, "m.jh"), join(root, "out")), /Nope/);
  });
});

// A list result (`returns [T]`): every form compiles, the result is list-typed
// so it fills a `[T]` parameter, and a non-record, non-list type is refused.
function listProgram(decls: string[], body: string[]): void {
  withTempDir((root) => {
    writeFileSync(
      join(root, "m.jh"),
      [
        "type R = { a: number }",
        "type Names = [string]",
        'type Kind = "x" | "y"',
        "def take(xs: [string]): string {",
        '  return "ok"',
        "}",
        ...decls,
        "export def main() {",
        ...body.map((l) => `  ${l}`),
        "}",
        "",
      ].join("\n"),
    );
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
}

test("every list returns form compiles (primitive, enum, record, named list, quoted)", () => {
  listProgram(
    [
      "script a = 'x' returns [string]",
      "script b = 'x' returns [number]",
      "script c = 'x' returns [boolean]",
      "script d = 'x' returns [Kind]",
      "script e = 'x' returns [R]",
      "script f = 'x' returns Names",
      `script g = 'x' returns "[string]"`,
    ],
    ["a()", "b()", "c()", "d()", "e()", "f()", "g()"],
  );
});

test("a list script result passes straight to a [T] parameter", () => {
  listProgram(["script names = 'x' returns [string]"], ["const xs = names()", "take(xs)"]);
});

test("a list script result is not assignable to a mismatched parameter", () => {
  assert.throws(
    () => listProgram(["script nums = 'x' returns [number]"], ["const xs = nums()", "take(xs)"]),
    /argument "xs" of "take" is not assignable to \[string\]/,
  );
});

test("returns naming a scalar type is E_VALIDATE (a record or a list)", () => {
  assert.throws(
    () => listProgram(["type S = string", "script s = 'x' returns S"], ["s()"]),
    /returns type "S" must be a record or a list/,
  );
});

test('returns "string" is E_PARSE (a record or a list)', () => {
  assert.throws(
    () => listProgram([`script s = 'x' returns "string"`], ["s()"]),
    /a script returns schema must be a record like \{ field: type, … \} or a list like \[T\]/,
  );
});

test("returns [Unknown] is E_VALIDATE naming the type", () => {
  assert.throws(() => listProgram(["script s = 'x' returns [Nope]"], ["s()"]), /unknown type "Nope"/);
});
