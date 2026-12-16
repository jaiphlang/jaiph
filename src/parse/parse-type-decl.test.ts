import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph, parsejaiphWithTrivia } from "../parser";
import { emitModule } from "../format/index";

// Top-level `type` declarations: parse shape, the contextual-keyword rules, and
// every `E_PARSE` case with its exact line and column.

function parseErr(src: string): { line: number; col: number; code: string; message: string } {
  try {
    parsejaiph(src, "t.jh");
  } catch (e) {
    const err = e as { line: number; col: number; code: string; message: string };
    return { line: err.line, col: err.col, code: err.code, message: err.message };
  }
  throw new Error("expected a parse error, got none");
}

function roundtrip(src: string): string {
  const { ast, trivia } = parsejaiphWithTrivia(src, "t.jh");
  return emitModule(ast, trivia);
}

test("parse: single-line record type", () => {
  const ast = parsejaiph('type Change = { path: string, note: string? }\n', "t.jh");
  assert.equal(ast.types?.length, 1);
  const t = ast.types![0];
  assert.equal(t.name, "Change");
  assert.deepEqual(t.type, {
    kind: "record",
    fields: [
      { name: "path", type: { kind: "scalar", type: "string" } },
      { name: "note", type: { kind: "optional", type: { kind: "scalar", type: "string" } } },
    ],
  });
});

test("parse: multi-line record type with trailing separator and type reference", () => {
  const src = [
    "type Change = { path: string }",
    "type Review = {",
    '  status: "approve" | "reject",',
    "  changes: [Change],",
    "}",
    "",
  ].join("\n");
  const ast = parsejaiph(src, "t.jh");
  assert.equal(ast.types?.length, 2);
  const review = ast.types![1];
  assert.equal(review.name, "Review");
  assert.deepEqual(review.type, {
    kind: "record",
    fields: [
      { name: "status", type: { kind: "enum", values: ["approve", "reject"] } },
      { name: "changes", type: { kind: "array", element: { kind: "type_ref", name: "Change", loc: { line: 4, col: 13 } } } },
    ],
  });
});

test("parse: export type is recorded in exports", () => {
  const ast = parsejaiph("export type Review = { ok: boolean }\n", "t.jh");
  assert.equal(ast.types?.length, 1);
  assert.ok(ast.exports.includes("Review"));
});

test("parse: a prompt returns an unquoted type reference (local and imported)", () => {
  const ast = parsejaiph(
    [
      "type Review = { status: string }",
      "export def main() {",
      '  const a = prompt "x" returns Review',
      '  const b = prompt "y" returns lib.Review',
      '  log "${a.status}${b}"',
      "}",
      "",
    ].join("\n"),
    "t.jh",
  );
  const steps = ast.defs[0].steps.filter((s) => s.type === "const");
  const a = steps[0] as Extract<typeof steps[number], { type: "const" }>;
  const b = steps[1] as Extract<typeof steps[number], { type: "const" }>;
  assert.equal(a.value.kind, "prompt");
  assert.deepEqual(a.value.kind === "prompt" ? a.value.returns : undefined, { kind: "type_ref", name: "Review", loc: { line: 3, col: 32 } });
  assert.deepEqual(b.value.kind === "prompt" ? b.value.returns : undefined, { kind: "type_ref", name: "Review", alias: "lib", loc: { line: 4, col: 32 } });
});

// --- contextual keyword: `type` is not reserved -----------------------------

test("parse: `const type = ...` still binds a variable named type", () => {
  const ast = parsejaiph('const type = "x"\n', "t.jh");
  assert.equal(ast.envDecls?.[0]?.name, "type");
  assert.equal(ast.types, undefined);
});

test("parse: a def may be named `type` and take a param named `type`", () => {
  const ast = parsejaiph(
    ["def type(type) {", '  log "${type}"', "}", "export def main() {", "  type(\"a\")", "}", ""].join("\n"),
    "t.jh",
  );
  assert.ok(ast.defs.some((d) => d.name === "type"));
  assert.equal(ast.types, undefined);
});

// --- E_PARSE cases with exact line and column -------------------------------

test("E_PARSE: a lowercase type name points at the name column", () => {
  const e = parseErr("type review = { a: string }\n");
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /type names start with an uppercase letter: Review/);
  assert.equal(e.line, 1);
  assert.equal(e.col, 6);
});

test("E_PARSE: a `type` declaration inside a def body is top-level only", () => {
  const e = parseErr(["export def main() {", "  type X = { a: string }", '  log "x"', "}", ""].join("\n"));
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /type declarations are top-level only/);
  assert.equal(e.line, 2);
  assert.equal(e.col, 3);
});

test("E_PARSE: `type Review` and `def Review` clash in the unified namespace", () => {
  const e = parseErr(
    ["type Review = { a: string }", "export def Review() {", '  log "x"', "}", ""].join("\n"),
  );
  assert.equal(e.code, "E_PARSE");
  assert.match(e.message, /duplicate name "Review".*already declared as type/);
  assert.equal(e.line, 2);
  assert.equal(e.col, 1);
});

// --- formatter round-trip ---------------------------------------------------

test("format: a short record type stays on one line; a long one breaks per field", () => {
  const short = "type Small = { a: string, b: number }\n\nexport def main() {\n  log \"x\"\n}\n";
  assert.equal(roundtrip(short), short);

  const long = roundtrip(
    'type Big = { status: "approve" | "reject" | "unsure", summary: string, author: string, reviewed_at: string, extra: string }\nexport def main() {\n  log "x"\n}\n',
  );
  assert.match(long, /type Big = \{\n {2}status: "approve" \| "reject" \| "unsure",\n/);
  // Idempotent: formatting the broken-out form again changes nothing.
  assert.equal(roundtrip(long), long);
});
