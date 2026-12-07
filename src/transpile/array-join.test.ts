// Array join (`xs.join(sep)`) — typed-records follow-up, next to `xs.length`.
// `.join` is array-only and yields a definite `string` (`string?` on an optional
// array). Elements must be scalar (string / number / boolean / string enum);
// record / array elements are E_VALIDATE. The separator is a double-quoted string
// literal (ordinary escapes, so `"\n"` is a newline) or a `string`-typed name.
// This file also covers `const NAME = OTHER` (binding a name to another name).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";
import { parsejaiphWithTrivia } from "../parser";
import { emitModule } from "../format/index";

/** Compile + run a program with `jaiph run --raw`; return combined stdout+stderr. */
function run(src: string): { status: number; out: string } {
  const root = mkdtempSync(join(tmpdir(), "jaiph-join-run-"));
  const file = join(root, "m.jh");
  writeFileSync(file, src);
  const cli = resolve(__dirname, "../cli.js");
  try {
    const res = spawnSync(process.execPath, [cli, "run", "--raw", file], { cwd: root, encoding: "utf8" });
    return { status: res.status ?? 1, out: `${res.stdout}${res.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Compile a program and return the thrown diagnostic message, or "" when it compiles. */
function compileError(src: string): string {
  const root = mkdtempSync(join(tmpdir(), "jaiph-join-c-"));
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
  return [
    "script load = '''",
    `  printf '${json}'`,
    "'''",
    `returns "${schema}"`,
    "export def main() {",
    "  const r = load()",
    ...body,
    "}",
    "",
  ].join("\n");
}

// -- Runtime behaviour -------------------------------------------------------

test("join: string, number, boolean, and enum elements print as canonical text", () => {
  const { status, out } = run(
    withLoad(
      '{"files":["a.ts","b.ts"],"nums":[1,2,3],"flags":[true,false],"sts":["open","done"]}',
      '{ files: [string], nums: [number], flags: [boolean], sts: [\\"open\\" | \\"done\\"] }',
      [
        '  log "files=${r.files.join(", ")}"',
        '  log "nums=${r.nums.join("-")}"',
        '  log "flags=${r.flags.join("/")}"',
        '  log "sts=${r.sts.join(", ")}"',
      ],
    ),
  );
  assert.equal(status, 0, out);
  assert.match(out, /files=a\.ts, b\.ts/);
  assert.match(out, /nums=1-2-3/);
  assert.match(out, /flags=true\/false/);
  assert.match(out, /sts=open, done/);
});

test("join: `\\n` separator is a real newline; a name separator resolves its value", () => {
  const { status, out } = run(
    withLoad('{"files":["a","b","c"]}', "{ files: [string] }", [
      '  log "start"',
      '  log "${r.files.join("\\n")}"',
      '  const sep = " :: "',
      '  log "named=${r.files.join(sep)}"',
    ]),
  );
  assert.equal(status, 0, out);
  // The LOG event serialises the newline inside its JSON string, so it reads as an
  // escaped `\n` in the raw event stream.
  assert.match(out, /a\\nb\\nc/);
  assert.match(out, /named=a :: b :: c/);
});

test("join: a bare `const` / `return` join binds a string; empty array joins to \"\"", () => {
  const { status, out } = run(
    withLoad('{"xs":["a","b"],"empty":[]}', "{ xs: [string], empty: [string] }", [
      "  const j = r.xs.join(\" | \")",
      '  log "const=${j}"',
      '  log "empty=[${r.empty.join(", ")}]"',
    ]),
  );
  assert.equal(status, 0, out);
  assert.match(out, /const=a \| b/);
  assert.match(out, /empty=\[\]/);
});

test("join: an optional array maps to string? and needs ?? (present-empty is \"\", absent is the default)", () => {
  const { status, out } = run(
    withLoad('{"tags":[]}', "{ tags: [string]? }", [
      '  log "present=[${r.tags.join(", ") ?? "MISS"}]"',
    ]),
  );
  assert.equal(status, 0, out);
  // The field is present (an empty array), so the join is "" and ?? keeps it.
  assert.match(out, /present=\[\]/);

  const absent = run(
    withLoad('{}', "{ tags: [string]? }", ['  log "absent=[${r.tags.join(", ") ?? "MISS"}]"']),
  );
  assert.equal(absent.status, 0, absent.out);
  assert.match(absent.out, /absent=\[MISS\]/);
});

test("join: a record field named join stays field access; .join(...) on an array joins", () => {
  const { status, out } = run(
    withLoad('{"join":"hi","xs":["a","b"]}', "{ join: string, xs: [string] }", [
      '  log "field=${r.join}"',
      '  log "joined=${r.xs.join("-")}"',
    ]),
  );
  assert.equal(status, 0, out);
  assert.match(out, /field=hi/);
  assert.match(out, /joined=a-b/);
});

test("join: inside a triple-quoted body", () => {
  const { status, out } = run(
    [
      "script load = '''",
      "  printf '{\"files\":[\"a.ts\",\"b.ts\"]}'",
      "'''",
      'returns "{ files: [string] }"',
      "export def main() {",
      "  const r = load()",
      "  const listing = \"\"\"",
      "    Review these files:",
      '    ${r.files.join(", ")}',
      "  \"\"\"",
      '  log "body=${listing}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /Review these files:/);
  assert.match(out, /a\.ts, b\.ts/);
});

test("join: in a call argument and in if / match subjects", () => {
  const { status, out } = run(
    [
      "script load = '''",
      "  printf '{\"xs\":[\"a\",\"b\",\"c\"]}'",
      "'''",
      'returns "{ xs: [string] }"',
      "script show = '''",
      '  echo "arg=$1"',
      "'''",
      "export def main() {",
      "  const r = load()",
      '  show(r.xs.join("+"))',
      '  if r.xs.join(",") == "a,b,c" {',
      '    log "if-eq"',
      "  }",
      '  const label = match r.xs.join(",") {',
      '    "a,b,c" => "all"',
      '    _ => "other"',
      "  }",
      '  log "label=${label}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /arg=a\+b\+c/);
  assert.match(out, /if-eq/);
  assert.match(out, /label=all/);
});

// -- Validator errors --------------------------------------------------------

test("join on record elements is E_VALIDATE with the map-them-first hint", () => {
  const msg = compileError(
    withLoad('{"rows":[{"a":"x"}]}', "{ rows: [{ a: string }] }", ['  log "${r.rows.join(", ")}"']),
  );
  assert.match(msg, /E_VALIDATE.*join needs scalar elements; map them first, for example \[x\.name for x in xs\]\.join\(", "\)/);
});

test("join on an array-of-arrays element is E_VALIDATE", () => {
  const msg = compileError(
    withLoad('{"grid":[["x"]]}', "{ grid: [[string]] }", ['  log "${r.grid.join(", ")}"']),
  );
  assert.match(msg, /E_VALIDATE.*join needs scalar elements/);
});

test(".join on a string is E_VALIDATE", () => {
  const msg = compileError('export def main(s: string) {\n  log "${s.join(", ")}"\n}\n');
  assert.match(msg, /E_VALIDATE.*\.join is only valid on arrays; "s" is not an array/);
});

test(".join on a record is E_VALIDATE", () => {
  const msg = compileError(withLoad('{"a":"x"}', "{ a: string }", ['  log "${r.join(", ")}"']));
  assert.match(msg, /E_VALIDATE.*\.join is only valid on arrays; "r" is not an array/);
});

test("a bare optional-array join without ?? is E_VALIDATE", () => {
  const msg = compileError(withLoad('{}', "{ tags: [string]? }", ['  log "${r.tags.join(", ")}"']));
  assert.match(msg, /E_VALIDATE.*"r\.tags\.join\(", "\)" is optional; write r\.tags\.join\(", "\) \?\? <default>/);
});

// -- Formatter round-trip ----------------------------------------------------

test("formatter round-trips every join position", () => {
  const source = [
    "channel ch",
    "",
    "export def main() {",
    '  const xs: [string] = ["a", "b"]',
    '  log "j=${xs.join(", ")}"',
    '  const a = xs.join(" | ")',
    '  const b = xs.join("\\n")',
    '  const sep = "-"',
    "  const c = xs.join(sep)",
    '  send "${xs.join(",")}" -> ch',
    '  return xs.join(", ")',
    "}",
    "",
  ].join("\n");
  const { ast, trivia } = parsejaiphWithTrivia(source, "join.jh");
  assert.equal(emitModule(ast, trivia), source);
});

// -- const NAME = OTHER (binding a name to another name) ---------------------

test("const NAME = OTHER: a record copy keeps the record type for later field access", () => {
  const { status, out } = run(
    withLoad('{"name":"x","tags":["p","q"]}', "{ name: string, tags: [string] }", [
      "  const r2 = r",
      '  log "copy=${r2.name}/${r2.tags.join(",")}"',
    ]),
  );
  assert.equal(status, 0, out);
  assert.match(out, /copy=x\/p,q/);
});

test("const NAME = OTHER: a string copy, and an annotated copy that matches, compile", () => {
  assert.equal(
    compileError(
      [
        "type R = { name: string }",
        "script load = '''",
        "  printf '{\"name\":\"x\"}'",
        "'''",
        "returns R",
        "export def main(s: string) {",
        "  const s2 = s",
        "  const r = load()",
        "  const r2: R = r",
        '  log "${s2}/${r2.name}"',
        "}",
        "",
      ].join("\n"),
    ),
    "",
  );
});

test("const NAME = OTHER: an optional field copy binds T? and needs ?? at its uses", () => {
  const bad = compileError(withLoad('{}', "{ tags: [string]? }", ["  const t = r.tags", '  log "${t.length}"']));
  assert.match(bad, /E_VALIDATE.*"t\.length" is optional; write t\.length \?\? <default>/);
  assert.equal(
    compileError(withLoad('{}', "{ tags: [string]? }", ["  const t = r.tags", '  log "${t.length ?? 0}"'])),
    "",
  );
});

test("const NAME: T = OTHER: an annotation that does not match is E_VALIDATE", () => {
  const msg = compileError(
    [
      "type R = { name: string }",
      "type Q = { other: number }",
      "script load = '''",
      "  printf '{\"name\":\"x\"}'",
      "'''",
      "returns R",
      "export def main() {",
      "  const r = load()",
      "  const r2: Q = r",
      '  log "ok"',
      "}",
      "",
    ].join("\n"),
  );
  assert.match(msg, /E_VALIDATE.*"r2" is not assignable to Q/);
});
