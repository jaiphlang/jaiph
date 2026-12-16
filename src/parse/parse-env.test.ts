import test from "node:test";
import assert from "node:assert/strict";
import { parseEnvDecl } from "./env";
import { BodyCursor } from "./body-cursor";

/** The cursor over `lines` and the position of 0-based line `idx`. */
function src(lines: string[], idx: number, filePath = "test.jh"): [BodyCursor, number] {
  return [BodyCursor.of(filePath, lines.join("\n")), lines.slice(0, idx).reduce((n, l) => n + l.length + 1, 0)];
}

test("parseEnvDecl: parses double-quoted single-line value", () => {
  const { envDecl, next } = parseEnvDecl(...src(['const FOO = "bar"'], 0));
  assert.equal(envDecl.name, "FOO");
  assert.equal(envDecl.value, "bar");
  assert.equal(next, src(['const FOO = "bar"'], 1)[1]);
});

test("parseEnvDecl: rejects single-quoted value", () => {
  assert.throws(
    () => parseEnvDecl(...src(["const NAME = 'hello'"], 0)),
    /single-quoted strings are not supported/,
  );
});

test("parseEnvDecl: parses bare value", () => {
  const { envDecl } = parseEnvDecl(...src(["const COUNT = 42"], 0));
  assert.equal(envDecl.name, "COUNT");
  assert.equal(envDecl.value, "42");
});

test("parseEnvDecl: rejects multiline double-quoted value", () => {
  const lines = [
    'const MSG = "hello',
    'world"',
  ];
  assert.throws(
    () => parseEnvDecl(...src(lines, 0)),
    /multiline strings use triple quotes/,
  );
});

test("parseEnvDecl: parses triple-quoted multiline value", () => {
  const lines = [
    'const MSG = """',
    "hello",
    "world",
    '"""',
  ];
  const { envDecl, next } = parseEnvDecl(...src(lines, 0));
  assert.equal(envDecl.name, "MSG");
  assert.equal(envDecl.value, "hello\nworld");
  assert.equal(next, src(lines, 4)[1]);
});

test("parseEnvDecl: triple-quoted with interpolation", () => {
  const lines = [
    'const MSG = """',
    "  Hello ${name}",
    "  Done",
    '"""',
  ];
  const { envDecl } = parseEnvDecl(...src(lines, 0));
  assert.equal(envDecl.value, "  Hello ${name}\n  Done");
});

test("parseEnvDecl: rejects unclosed double-quoted string as multiline error", () => {
  assert.throws(
    () => parseEnvDecl(...src(['const X = "no close'], 0)),
    /multiline strings use triple quotes/,
  );
});

test("parseEnvDecl: rejects single-quoted string even if unterminated", () => {
  assert.throws(
    () => parseEnvDecl(...src(["const X = 'no close"], 0)),
    /single-quoted strings are not supported/,
  );
});

test("parseEnvDecl: fails on content after closing double quote", () => {
  assert.throws(
    () => parseEnvDecl(...src(['const X = "val" extra'], 0)),
    /unexpected content after closing quote/,
  );
});

test("parseEnvDecl: rejects single-quoted string with trailing content", () => {
  assert.throws(
    () => parseEnvDecl(...src(["const X = 'val' extra"], 0)),
    /single-quoted strings are not supported/,
  );
});

test("parseEnvDecl: fails on invalid declaration format", () => {
  assert.throws(
    () => parseEnvDecl(...src(["not a const"], 0)),
    /invalid declaration/,
  );
});

test("parseEnvDecl: rejects legacy local keyword", () => {
  assert.throws(
    () => parseEnvDecl(...src(['local X = "v"'], 0)),
    /invalid declaration/,
  );
});

test("parseEnvDecl: \\\" decodes to a quote; other backslashes stay", () => {
  const { envDecl } = parseEnvDecl(...src(['const X = "say \\"hi\\" \\d"'], 0));
  assert.equal(envDecl.name, "X");
  assert.equal(envDecl.value, 'say "hi" \\d');
  assert.equal(envDecl.tripleQuoted, undefined);
});

test("parseEnvDecl: exactly one `=` still parses the three value shapes unchanged", () => {
  const quoted = parseEnvDecl(...src(['const x = "y"'], 0)).envDecl;
  assert.deepEqual(quoted, { name: "x", value: "y", loc: { line: 1, col: 1 }, wasQuoted: true });

  const bare = parseEnvDecl(...src(["const x = y"], 0)).envDecl;
  assert.deepEqual(bare, { name: "x", value: "y", loc: { line: 1, col: 1 } });

  const triple = parseEnvDecl(...src(['const x = """', "y", '"""'], 0)).envDecl;
  assert.deepEqual(triple, {
    name: "x",
    value: "y",
    loc: { line: 1, col: 1 },
    wasQuoted: true,
    tripleQuoted: true,
  });
});

test("parseEnvDecl: `==`/`=>`/`=~` are shape errors at the operator's column", () => {
  for (const op of ["==", "=>", "=~"]) {
    assert.throws(
      () => parseEnvDecl(...src([`const x ${op} "y"`], 0)),
      /:1:9 E_PARSE invalid declaration — expected: const NAME = VALUE/,
      op,
    );
  }
});

// Module-level record / array literal consts: the def-level literal grammar,
// data only, single- or multi-line, with an optional `: T` annotation.

const ROSTER = [
  "const roster: [Tier] = [",
  '  { name: "deep", agents: [{ backend: "claude", model: "opus" }] },',
  '  { name: "quick", agents: [{ backend: "claude", model: "sonnet" }] },',
  "]",
];

test("parseEnvDecl: multi-line annotated array literal with a trailing comma", () => {
  const { envDecl, next } = parseEnvDecl(...src(ROSTER, 0));
  assert.equal(envDecl.name, "roster");
  assert.equal(envDecl.value, "");
  assert.deepEqual(envDecl.annotation, { kind: "array", element: { kind: "type_ref", name: "Tier", loc: { line: 1, col: 16 } } });
  assert.equal(envDecl.literal?.kind, "array_lit");
  const elements = (envDecl.literal as { elements: { kind: string }[] }).elements;
  assert.deepEqual(elements.map((e) => e.kind), ["record_lit", "record_lit"]);
  assert.equal(next, src(ROSTER, 4)[1]);
});

test("parseEnvDecl: single-line unannotated record literal", () => {
  const { envDecl } = parseEnvDecl(...src(['const cfg = { name: "x", limit: 3, on: true }'], 0));
  assert.equal(envDecl.annotation, undefined);
  assert.deepEqual(envDecl.literal, {
    kind: "record_lit",
    loc: { line: 1, col: 13 },
    fields: [
      { name: "name", value: { kind: "literal", raw: '"x"' }, loc: { line: 1, col: 15 } },
      { name: "limit", value: { kind: "literal", raw: "3" }, loc: { line: 1, col: 26 } },
      { name: "on", value: { kind: "literal", raw: "true" }, loc: { line: 1, col: 36 } },
    ],
  });
});

test("parseEnvDecl: a call, prompt, inline script, capture or comprehension in a module literal is E_PARSE", () => {
  const cases: [string, RegExp][] = [
    ["const x = { a: foo() }", /:1:16 E_PARSE a module-level const holds data only/],
    ['const x = { a: prompt "hi" }', /:1:16 E_PARSE a module-level const holds data only/],
    ["const x = ['echo hi'()]", /:1:12 E_PARSE a module-level const holds data only/],
    ['const x = { a: "v=${foo()}" }', /:1:13 E_PARSE a module-level const holds data only/],
    ["const x = [a for a in b]", /:1:11 E_PARSE a module-level const holds data only/],
    ["const x: [string] = [f()]", /:1:22 E_PARSE a module-level const holds data only/],
  ];
  for (const [line, re] of cases) {
    assert.throws(() => parseEnvDecl(...src([line], 0)), re, line);
  }
});

test("parseEnvDecl: a module const annotation needs a literal value; trailing text is rejected", () => {
  assert.throws(
    () => parseEnvDecl(...src(['const x: string = "s"'], 0)),
    /:1:19 E_PARSE a module-level const annotation needs a record or array literal value/,
  );
  assert.throws(() => parseEnvDecl(...src(["const x = { a: 1 } extra"], 0)), /E_PARSE unexpected content after literal/);
});
