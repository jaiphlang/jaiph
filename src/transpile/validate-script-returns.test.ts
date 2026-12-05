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
    /field "bogus" is not defined in the returns schema for "c"; available fields: name, port/,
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
      /field "bogus" is not defined in the returns schema for "c"; available fields: name, port/,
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
