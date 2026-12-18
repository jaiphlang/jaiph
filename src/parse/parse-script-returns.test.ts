// `returns T` on script declarations (typed-records 4/11). A named script, an
// `import script`, and a nested script may declare the record type their stdout
// parses into — the same unquoted `returns { … }` / `returns [T]` /
// `returns TypeName` type a prompt uses, parsed into one TypeExpr. An inline script cannot (it has no name). Placement mirrors named
// prompts: on the body line for a one-liner, on the line after the closing '''
// for a fenced body.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { JaiphError } from "../errors";
import { printType, type TypeExpr } from "../prompt-schema";

/** Print a parsed `returns` type (undefined when absent). */
function ret(t: TypeExpr | undefined): string | undefined {
  return t ? printType(t) : undefined;
}

/** Capture a parse error's {code, line, col, message}. */
function parseErr(src: string): { code: string; line: number; col: number; message: string } {
  try {
    parsejaiph(src, "test.jh");
  } catch (e) {
    const je = e as JaiphError;
    return { code: je.code, line: je.line, col: je.col, message: je.message };
  }
  throw new Error("expected a parse error");
}

test("one-line script: returns TypeName on the same line", () => {
  const mod = parsejaiph("script load = 'cat config.json' returns Config", "test.jh");
  assert.equal(mod.scripts[0].body, "cat config.json");
  assert.equal(ret(mod.scripts[0].returns), "Config");
});

test("one-line script: returns an inline record", () => {
  const mod = parsejaiph(`script load = 'cat x' returns { ok: boolean }`, "test.jh");
  assert.equal(ret(mod.scripts[0].returns), "{ ok: boolean }");
});

test("one-line script: returns alias.Name", () => {
  const mod = parsejaiph("script load = 'cat x' returns lib.Config", "test.jh");
  assert.equal(ret(mod.scripts[0].returns), "lib.Config");
});

test("one-line script: env clause stays before =, returns after the body", () => {
  const mod = parsejaiph("script load env { TOKEN } = 'cat x' returns Config", "test.jh");
  assert.deepEqual(mod.scripts[0].env?.map((e) => e.name), ["TOKEN"]);
  assert.equal(ret(mod.scripts[0].returns), "Config");
});

test("fenced script: returns on the line after the closing '''", () => {
  const src = ["script load = '''", "cat config.json", "'''", "returns Config", ""].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.scripts[0].body, "cat config.json");
  assert.equal(ret(mod.scripts[0].returns), "Config");
});

test("fenced script: a plain closing fence still leaves returns unset", () => {
  const src = ["script load = '''", "cat config.json", "'''", "export def main() {", "  load()", "}", ""].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.scripts[0].returns, undefined);
});

test("import script: returns after the path/alias", () => {
  const src = ['import script "./load.py" as load returns Config', "export def main() {", "  load()", "}"].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.scriptImports?.[0].alias, "load");
  assert.equal(ret(mod.scriptImports?.[0].returns), "Config");
});

test("import script: returns after the optional env clause", () => {
  const src = [
    'import script "./load.py" as load env { TOKEN } returns Config',
    "export def main() {", "  load()", "}",
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.deepEqual(mod.scriptImports?.[0].env?.map((e) => e.name), ["TOKEN"]);
  assert.equal(ret(mod.scriptImports?.[0].returns), "Config");
});

test("import script: returns alias.Name", () => {
  const src = ['import script "./load.py" as load returns lib.Config', "export def main() {", "  load()", "}"].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(ret(mod.scriptImports?.[0].returns), "lib.Config");
});

test("nested script in a def accepts returns", () => {
  const src = [
    "type Config = { ok: boolean }",
    "export def main() {",
    "  script load = 'cat x' returns Config",
    "  load()",
    "}",
    "",
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  const decl = mod.defs[0].steps.find((s) => s.type === "local_decl");
  assert.ok(decl && decl.type === "local_decl" && decl.decl.kind === "script");
  if (decl.type === "local_decl" && decl.decl.kind === "script") {
    assert.equal(ret(decl.decl.script.returns), "Config");
  }
});

test("inline script cannot declare a result type (E_PARSE, names the script)", () => {
  const src = ["export def main() {", "  const c = 'cat x'() returns Config", "}", ""].join("\n");
  const err = parseErr(src);
  assert.equal(err.code, "E_PARSE");
  assert.equal(err.line, 2);
  assert.equal(err.col, 13);
  assert.match(err.message, /name the script to declare its result type: script x = '…' returns T/);
});

test("fenced script: a misplaced returns on the closing fence line is E_PARSE", () => {
  const src = ["script load = '''", "cat x", "''' returns Config", ""].join("\n");
  const err = parseErr(src);
  assert.equal(err.code, "E_PARSE");
  assert.equal(err.line, 1);
  assert.match(err.message, /returns goes on the line after the closing ''' fence/);
});

test("one-line script: a single-quoted returns schema is rejected", () => {
  const err = parseErr("script load = 'cat x' returns '{ ok: boolean }'");
  assert.equal(err.code, "E_PARSE");
  assert.equal(err.line, 1);
});

// A list result (`returns [T]`) is an array node; a named list type is an
// ordinary type reference.
test("one-line script: returns [string] (unquoted list)", () => {
  const mod = parsejaiph("script names = 'cat x' returns [string]", "test.jh");
  assert.equal(ret(mod.scripts[0].returns), "[string]");
});

test("one-line script: a quoted returns schema is E_PARSE with the unquoted hint", () => {
  const err = parseErr(`script names = 'cat x' returns "[string]"`);
  assert.equal(err.code, "E_PARSE");
  assert.equal(err.col, 32);
  assert.match(err.message, /returns takes an unquoted type, not a string: returns \[string\]/);
});

test("one-line script: returns type ref carries the name's position", () => {
  const mod = parsejaiph("script load = 'cat x' returns Config", "test.jh");
  assert.deepEqual(mod.scripts[0].returns, { kind: "type_ref", name: "Config", loc: { line: 1, col: 31 } });
});

test("one-line script: returns Names for type Names = [string]", () => {
  const mod = parsejaiph("type Names = [string]\nscript names = 'cat x' returns Names", "test.jh");
  assert.equal(ret(mod.scripts[0].returns), "Names");
});

test("fenced script and import script: returns [R] for a record type R", () => {
  const src = [
    "type R = { a: number }",
    'import script "./load.py" as load returns [R]',
    "script recs = '''",
    "cat x",
    "'''",
    "returns [R]",
    "",
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(ret(mod.scripts[0].returns), "[R]");
  assert.equal(ret(mod.scriptImports?.[0].returns), "[R]");
});

test("one-line script: returns on the next line, as after a fenced block", () => {
  const src = ["type R = { tag: string }", String.raw`script mk = 'printf "%s" "{\"tag\":\"x\"}"'`, "returns R", ""].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.scripts[0].body, String.raw`printf "%s" "{\"tag\":\"x\"}"`);
  assert.equal(ret(mod.scripts[0].returns), "R");
});

test("tagged one-line script: returns on the next line", () => {
  const mod = parsejaiph(["script mk = python3'print(1)'", 'returns { a: number }', ""].join("\n"), "test.jh");
  assert.equal(mod.scripts[0].lang, "python3");
  assert.equal(ret(mod.scripts[0].returns), "{ a: number }");
});

test("nested one-line script: returns on the next line", () => {
  const src = ["type R = { tag: string }", "export def main() {", "  script mk = 'cat x'", "  returns R", "  mk()", "}", ""].join("\n");
  const mod = parsejaiph(src, "test.jh");
  const nested = JSON.stringify(mod);
  assert.match(nested, /"returns":\{"kind":"type_ref","name":"R"/);
});
