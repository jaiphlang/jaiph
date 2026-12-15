// Array indexing (`xs[i]`) and length (`xs.length`) — typed-records follow-up.
// Indexing yields an optional element (`T?`, needs `??`); `.length` is a definite
// `number`. An out-of-range / negative / non-integer index is absent at runtime,
// never a failure. A bash script body still keeps `${arr[0]}` (bash syntax).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

/** Compile + run a program with `jaiph run --raw`; return combined stdout+stderr. */
function run(src: string): { status: number; out: string } {
  const root = mkdtempSync(join(tmpdir(), "jaiph-idx-run-"));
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
  const root = mkdtempSync(join(tmpdir(), "jaiph-idx-c-"));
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

// -- Runtime behaviour -------------------------------------------------------

test("array indexing: in range, out of range, negative, non-integer, number index, nested, length", () => {
  const { status, out } = run(
    [
      "export def main() {",
      '  const xs: [string] = ["a", "b", "c"]',
      '  log "in=${xs[0] ?? "none"}"',
      '  log "oob=${xs[9] ?? "none"}"',
      '  log "len=${xs.length}"',
      "  const n = xs.length",
      '  log "atlen=${xs[n] ?? "none"}"', // n === length → out of range → absent
      '  const m: [[string]] = [["x", "y"], ["z"]]',
      '  log "nested=${m[0][1] ?? "-"}"',
      '  log "nestedmiss=${m[5][0] ?? "-"}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /in=a/);
  assert.match(out, /oob=none/);
  assert.match(out, /len=3/);
  assert.match(out, /atlen=none/);
  assert.match(out, /nested=y/);
  assert.match(out, /nestedmiss=-/);
});

test("array indexing: negative / non-integer number index reads absent", () => {
  const { status, out } = run(
    [
      "script neg = '''",
      '  printf \'{"i": -1, "f": 1.5}\'',
      "'''",
      'returns "{ i: number, f: number }"',
      "export def main() {",
      '  const xs: [string] = ["a", "b"]',
      "  const nums = neg()",
      "  const i = nums.i",
      "  const f = nums.f",
      '  log "neg=${xs[i] ?? "absent"}"',
      '  log "frac=${xs[f] ?? "absent"}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /neg=absent/);
  assert.match(out, /frac=absent/);
});

test("indexing through an optional field maps over absence", () => {
  const { status, out } = run(
    [
      "type R = { tags: [string]? }",
      'script load = \'\'\'\n  printf \'{}\'\n\'\'\'\nreturns R',
      "export def main() {",
      "  const r = load()",
      '  log "tag=${r.tags[0] ?? "none"}"', // tags absent → whole path absent
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /tag=none/);
});

test(".length on empty array is 0; on an optional array needs ?? and maps over absence", () => {
  const { status, out } = run(
    [
      "type R = { tags: [string]? }",
      'script load = \'\'\'\n  printf \'{"tags": []}\'\n\'\'\'\nreturns R',
      "export def main() {",
      '  const empty: [string] = []',
      '  log "empty=${empty.length}"',
      "  const r = load()",
      '  log "tags=${r.tags.length ?? 0}"', // present empty → 0
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /empty=0/);
  assert.match(out, /tags=0/);
});

test("a record field named length keeps working as ordinary field access", () => {
  const { status, out } = run(
    [
      "type R = { length: string }",
      "script load = '''",
      '  printf \'{"length": "forty-two"}\'',
      "'''",
      "returns R",
      "export def main() {",
      "  const r = load()",
      '  log "len=${r.length}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0, out);
  assert.match(out, /len=forty-two/);
});

// -- Validator errors --------------------------------------------------------

test("a bare xs[0] without ?? is E_VALIDATE", () => {
  const msg = compileError('export def main() {\n  const xs: [string] = ["a"]\n  log "${xs[0]}"\n}\n');
  assert.match(msg, /E_VALIDATE "xs\[0\]" is optional; write xs\[0\] \?\? <default>/);
});

test("indexing a string is E_VALIDATE", () => {
  const msg = compileError('export def main(s: string) {\n  log "${s[0] ?? "x"}"\n}\n');
  assert.match(msg, /E_VALIDATE.*"s" is not an array; it cannot be indexed/);
});

test("a string index is E_VALIDATE", () => {
  const msg = compileError('export def main() {\n  const xs: [string] = ["a"]\n  const k = "hi"\n  log "${xs[k] ?? "x"}"\n}\n');
  assert.match(msg, /E_VALIDATE.*index "k" must be a non-negative integer or a number/);
});

test(".length on a string is E_VALIDATE", () => {
  const msg = compileError('export def main(s: string) {\n  log "${s.length}"\n}\n');
  assert.match(msg, /E_VALIDATE.*\.length is only valid on arrays; "s" is not an array/);
});

test("an untyped-const index hints to declare it as a number", () => {
  const msg = compileError('export def main() {\n  const xs: [string] = ["a"]\n  const i = 1\n  log "${xs[i] ?? "x"}"\n}\n');
  assert.match(msg, /index "i" must be a non-negative integer or a number; declare it const i: number = 1/);
});

test("a string index inside `?? ` reports the real index problem", () => {
  const msg = compileError('export def main(r) {\n  const x = r.xs["a"] ?? ""\n}\n');
  assert.match(msg, /E_PARSE.*an index must be a non-negative integer literal or a number-typed name/);
});

test("a negative or decimal index inside `??` is refused, not dropped", () => {
  // The lexer reads `-1` and `1.5` as one number token; the index check must
  // still refuse them, or the hop is dropped and the whole list comes back.
  for (const idx of ["-1", "1.5"]) {
    const msg = compileError(`type R = { xs: [string]? }\nexport def main(r: R) {\n  const v = r.xs[${idx}] ?? []\n}\n`);
    assert.match(msg, /E_PARSE.*an index must be a non-negative integer literal or a number-typed name/, idx);
  }
});

// -- The bash carve-out is unchanged -----------------------------------------

test("a bash script body keeps `${arr[0]}`: compiles and runs", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-indexing-script-"));
  const file = join(root, "s.jh");
  writeFileSync(
    file,
    [
      "script pick = '''",
      "  arr=(alpha beta gamma)",
      '  echo "${arr[0]}"',
      "'''",
      "export def main() {",
      "  const first = pick()",
      '  log "first=${first}"',
      "}",
      "",
    ].join("\n"),
  );
  // Compiles: no diagnostic.
  assert.doesNotThrow(() => buildScripts(file, join(root, "out")));

  // Runs: the bash array index resolves to the first element. Spawn the built
  // CLI so node:test's own stdout reporter is not intercepted.
  const cli = resolve(__dirname, "../cli.js");
  let res: ReturnType<typeof spawnSync>;
  try {
    res = spawnSync(process.execPath, [cli, "run", "--raw", file], { cwd: root, encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(res.status, 0);
  assert.match(`${res.stdout}${res.stderr}`, /first=alpha/);
});
