// String split (`s.lines()` / `s.split(sep)`) — the inverse of `xs.join(sep)`.
// Both turn a `string` (a plain binding, a string field, or a string enum) into a
// `[string]`, usable wherever a field path is (`${…}`, `const`, `if` / `match`
// subjects, call arguments, literal fields, `return`, `send`) and wherever an
// array source is (`for`, comprehensions, `fold`, `.length`, `[index]`, `.join`).
// The text is split as is, never parsed as JSON.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";
import { parsejaiphWithTrivia } from "../parser";
import { emitModule } from "../format/index";

/** Compile + run a program with `jaiph run --raw`; return its status, LOG messages, and raw output. */
function run(src: string): { status: number; logs: string[]; out: string } {
  const root = mkdtempSync(join(tmpdir(), "jaiph-split-run-"));
  const file = join(root, "m.jh");
  writeFileSync(file, src);
  const cli = resolve(__dirname, "../cli.js");
  try {
    const res = spawnSync(process.execPath, [cli, "run", "--raw", file], { cwd: root, encoding: "utf8" });
    const out = `${res.stdout}${res.stderr}`;
    const logs: string[] = [];
    for (const line of out.split("\n")) {
      if (!line.startsWith("__JAIPH_EVENT__ ")) continue;
      const ev = JSON.parse(line.slice("__JAIPH_EVENT__ ".length)) as { type: string; message?: string };
      if (ev.type === "LOG") logs.push(ev.message ?? "");
    }
    return { status: res.status ?? 1, logs, out };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Compile a program and return the thrown diagnostic message, or "" when it compiles. */
function compileError(src: string): string {
  const root = mkdtempSync(join(tmpdir(), "jaiph-split-c-"));
  writeFileSync(join(root, "m.jh"), src);
  try {
    buildScripts(join(root, "m.jh"), join(root, "out"));
    return "";
  } catch (e) {
    return (e as Error).message;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A `load` script returning the given JSON against the given `returns` schema. */
function withLoad(json: string, schema: string, body: string[]): string {
  return ["script load = '''", `  printf '${json}'`, "'''", `returns "${schema}"`, "export def main() {", "  const r = load()", ...body, "}", ""].join(
    "\n",
  );
}

// -- Runtime (end to end; the exact split results are unit-tested in
// src/runtime/kernel/record-path.split.test.ts) --------------------------------

test("split(name) with an empty separator fails at run time", () => {
  const { status, logs, out } = run(
    ["export def main() {", '  const ab = "a,b"', '  const sep = ""', '  log "before"', '  log "${ab.split(sep)}"', '  log "after"', "}", ""].join("\n"),
  );
  assert.equal(status, 1, out);
  assert.deepEqual(logs, ["before"]);
  assert.match(out, /\.split\(sep\): the separator \\"sep\\" is empty/);
});

test("for over a script's output .lines(), and a comprehension filter dropping empty lines", () => {
  const { status, logs, out } = run(
    [
      "script files = '''",
      "  printf 'a.ts\\nb.ts\\n\\nc.ts\\n'",
      "'''",
      "export def main() {",
      "  const out = files()",
      "  for l in out.lines() {",
      '    log "line=[${l}]"',
      "  }",
      '  const kept = [l for l in out.lines() if l != ""]',
      '  log "kept=${kept}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.deepEqual(logs, ["line=[a.ts]", "line=[b.ts]", "line=[]", "line=[c.ts]", 'kept=["a.ts","b.ts","c.ts"]']);
});

test("lines / split in every value position: ${…}, const, if, match, call arg, literal, fold, return, send", () => {
  const { status, logs, out } = run(
    [
      "script files = '''",
      "  printf 'a\\nb\\nc\\n'",
      "'''",
      "script show = '''",
      '  echo "arg=$1"',
      "'''",
      "channel ch",
      "def first_line(s: string): string {",
      '  return s.lines()[0] ?? ""',
      "}",
      "def as_list(s: string): [string] {",
      "  return s.lines()",
      "}",
      "export def main() {",
      "  const out = files()",
      '  log "count=${out.lines().length} joined=${out.lines().join("+")}"',
      '  const first = out.lines()[0] ?? "none"',
      '  const missing = out.lines()[9] ?? "none"',
      '  log "first=${first} missing=${missing}"',
      '  const csv = "x,y,z"',
      '  const sep = ","',
      "  const parts = csv.split(sep)",
      '  log "parts=${parts}"',
      "  if out.lines().length > 2 {",
      '    log "if-many"',
      "  }",
      '  if csv.split(",").join("") == "xyz" {',
      '    log "if-eq"',
      "  }",
      '  const label = match csv.split(",").join("-") {',
      '    "x-y-z" => "matched"',
      '    _ => "other"',
      "  }",
      '  log "label=${label}"',
      '  show(out.lines().join(";"))',
      "  const rec = { items: out.lines(), n: out.lines().length }",
      '  log "rec=${rec}"',
      "  const total = out.lines() fold (acc: number = 0, x) {",
      "    return acc",
      "  }",
      '  log "fold=${total}"',
      "  const fl = first_line(out)",
      "  const xs = as_list(out)",
      '  log "fl=${fl} xs=${xs}"',
      '  send csv.split(",").join("|") -> ch',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.deepEqual(logs, [
    "count=3 joined=a+b+c",
    "first=a missing=none",
    'parts=["x","y","z"]',
    "if-many",
    "if-eq",
    "label=matched",
    'rec={"items":["a","b","c"],"n":3}',
    "fold=0",
    'fl=a xs=["a","b","c"]',
  ]);
  assert.match(out, /arg=a;b;c/);
});

test("a string record field splits; a field named lines without () stays field access", () => {
  const { status, logs, out } = run(
    withLoad('{"lines":"p\\\\nq","body":"x,y"}', "{ lines: string, body: string }", [
      '  log "field=${r.lines}"',
      '  log "split=${r.lines.lines()} body=${r.body.split(",")}"',
    ]),
  );
  assert.equal(status, 0, out);
  assert.deepEqual(logs, ["field=p\nq", 'split=["p","q"] body=["x","y"]']);
});

test("an optional string maps to [string]? and ?? [] supplies the default", () => {
  const { status, logs, out } = run(
    withLoad('{"a":"x\\\\ny"}', "{ a: string?, b: string? }", [
      "  const xs = r.a.lines() ?? []",
      "  const ys = r.b.lines() ?? []",
      '  log "xs=${xs} ys=${ys}"',
    ]),
  );
  assert.equal(status, 0, out);
  assert.deepEqual(logs, ['xs=["x","y"] ys=[]']);
});

// -- Validator ----------------------------------------------------------------

test("every accepted position compiles", () => {
  const src = [
    "script files = '''",
    "  printf 'a\\nb\\n'",
    "'''",
    "script show = '''",
    '  echo "$1"',
    "'''",
    "channel ch",
    "def first_line(s: string): string {",
    '  return s.lines()[0] ?? ""',
    "}",
    "export def main() {",
    "  const out = files()",
    '  log "${out.lines().length} ${out.lines().join(", ")} ${out.split(",")}"',
    "  const a = out.lines()",
    '  const b = out.split(",")',
    '  const c = out.lines()[0] ?? ""',
    "  const n = out.lines().length",
    "  for l in out.lines() {",
    '    log "${l}"',
    "  }",
    '  const kept = [l for l in out.lines() if l != ""]',
    "  const total = out.lines() fold (acc: number = 0, x) {",
    "    return acc",
    "  }",
    "  if out.lines().length > 1 {",
    '    log "many"',
    "  }",
    '  const m = match out.split(",").join("") {',
    '    "ab" => "y"',
    '    _ => "n"',
    "  }",
    '  show(out.lines().join(";"))',
    "  const rec = { items: out.lines() }",
    '  send out.lines().join(",") -> ch',
    "  return out.lines()",
    "}",
    "",
  ].join("\n");
  assert.equal(compileError(src), "");
});

test(".lines() / .split on a non-string is E_VALIDATE naming the type; an array suggests .join", () => {
  const schema = "{ files: [string], n: number, meta: { a: string } }";
  const json = '{"files":["a"],"n":1,"meta":{"a":"x"}}';
  assert.match(
    compileError(withLoad(json, schema, ['  log "${r.files.lines()}"'])),
    /E_VALIDATE.*\.lines\(\) needs a string; "files" is an array; to make a string from it use \.join\(sep\)/,
  );
  assert.match(
    compileError(withLoad(json, schema, ['  const x = r.files.split(",")'])),
    /E_VALIDATE.*\.split\(sep\) needs a string; "files" is an array; to make a string from it use \.join\(sep\)/,
  );
  assert.match(compileError(withLoad(json, schema, ['  log "${r.n.split(",")}"'])), /E_VALIDATE.*\.split\(sep\) needs a string; "n" is a number/);
  assert.match(compileError(withLoad(json, schema, ['  log "${r.meta.lines()}"'])), /E_VALIDATE.*\.lines\(\) needs a string; "meta" is a record/);
  assert.match(compileError(withLoad(json, schema, ['  log "${r.lines()}"'])), /E_VALIDATE.*\.lines\(\) needs a string; "r" is a record/);
});

test("an optional receiver without ?? is E_VALIDATE", () => {
  const msg = compileError(withLoad('{}', "{ a: string? }", ['  log "${r.a.lines()}"']));
  assert.match(msg, /E_VALIDATE.*"r\.a\.lines\(\)" is optional; write r\.a\.lines\(\) \?\? <default>/);
  const viaConst = compileError(withLoad('{}', "{ a: string? }", ["  const s = r.a", "  for l in s.lines() {", '    log "${l}"', "  }"]));
  assert.match(viaConst, /E_VALIDATE.*"s\.lines\(\)" is optional; write s\.lines\(\) \?\? <default>/);
});

test("a field named lines / split without () stays field access", () => {
  assert.equal(compileError(withLoad('{"lines":"x","split":"y"}', "{ lines: string, split: string }", ['  log "${r.lines} ${r.split}"'])), "");
  // On a plain string, `.lines` without `()` is a field access, not the method.
  assert.match(
    compileError(["export def main() {", '  const s = "a"', '  log "${s.lines}"', "}", ""].join("\n")),
    /E_VALIDATE.*"s" is not a typed prompt capture/,
  );
});

test("an empty literal separator, and an unknown base, are E_VALIDATE", () => {
  assert.match(
    compileError(["export def main() {", '  const s = "a"', '  log "${s.split("")}"', "}", ""].join("\n")),
    /E_VALIDATE.*\.split needs a non-empty separator/,
  );
  assert.match(
    compileError(["export def main() {", "  const a = zz.lines()", "}", ""].join("\n")),
    /E_VALIDATE.*unknown identifier "zz"/,
  );
  assert.match(
    compileError(["export def main() {", "  for x in zz.lines() {", '    log "${x}"', "  }", "}", ""].join("\n")),
    /E_VALIDATE.*unknown identifier "zz"/,
  );
});

test("a malformed .lines() / .split / .join argument list names the method, not an import alias", () => {
  const cases: [string, RegExp][] = [
    ["  const y = s.split()", /E_VALIDATE s\.split\(…\): takes one separator, a double-quoted string or a name: \.split\(","\)/],
    ['  const y = s.lines(",")', /E_VALIDATE s\.lines\(…\): takes no arguments: \.lines\(\)/],
    ['  log "${s.split()}"', /E_VALIDATE s\.split\(…\): takes one separator/],
    ["  const y = s.join()", /E_VALIDATE s\.join\(…\): takes one separator, a double-quoted string or a name: \.join\(", "\)/],
  ];
  for (const [line, re] of cases) {
    const msg = compileError(["export def main() {", '  const s = "a"', line, "}", ""].join("\n"));
    assert.match(msg, re, line);
    assert.doesNotMatch(msg, /import alias/, line);
  }
});

test('a "\\"" separator: rejected where the path is read through string text, accepted elsewhere', () => {
  // `const` / `return` / `${…}` read the path through string text, which is
  // `\"`-decoded first, so the separator cannot survive: a clear E_PARSE, not a
  // misleading call-target error or a run-time failure.
  for (const line of ['  const y = q.split("\\"")', '  log "${q.split("\\"")}"', '  log "${xs.join("\\"")}"', '  return q.split("\\"")', '  send q.split("\\"").join(",") -> ch']) {
    const msg = compileError(["channel ch", "export def main() {", '  const q = "a"', '  const xs = ["a"]', line, "}", ""].join("\n"));
    assert.match(msg, /E_PARSE a separator containing a double quote is not supported here; bind it to a const first/, line);
  }
  // The suggested rewrite, and the positions that never go through string text, run.
  const { status, logs, out } = run(
    [
      "export def main() {",
      '  const q = """',
      'a"b',
      '"""',
      '  const dq = "\\""',
      '  log "${q.split(dq)} ${q.split(dq).join(dq)}"',
      '  for x in q.split("\\"") {',
      '    log "x=${x}"',
      "  }",
      '  if q.split("\\"").length == 2 {',
      '    log "two"',
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.deepEqual(logs, ['["a","b"] a"b', "x=a", "x=b", "two"]);
});

test("for over a plain string points at .lines()", () => {
  const msg = compileError(["export def main(p) {", "  for x in p {", '    log "${x}"', "  }", "}", ""].join("\n"));
  assert.match(msg, /E_VALIDATE.*for iterates arrays only; "p" is a string\. Loop over its lines with for x in p\.lines\(\)/);
});

// -- Formatter round-trip -----------------------------------------------------

test("formatter round-trips every lines / split form", () => {
  const source = [
    "channel ch",
    "",
    "export def main(out) {",
    "  for l in out.lines() {",
    '    log "${l}"',
    "  }",
    '  const kept = [l for l in out.lines() if l != ""]',
    "  const n = out.lines().length",
    '  const first = out.lines()[0] ?? ""',
    '  const sep = ","',
    "  const parts = out.split(sep)",
    '  const p2 = out.split(",").join(" + ")',
    '  log "j=${out.lines().join(", ")}"',
    "  if out.lines().length > 1 {",
    '    log "many"',
    "  }",
    "  const total = out.lines() fold (acc: number = 0, x) {",
    "    return acc",
    "  }",
    '  send "${out.split(",").join("-")}" -> ch',
    "  return out.lines()",
    "}",
    "",
  ].join("\n");
  const { ast, trivia } = parsejaiphWithTrivia(source, "split.jh");
  assert.equal(emitModule(ast, trivia), source);
});
