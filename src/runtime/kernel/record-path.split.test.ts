// Runtime resolution of the string-splitting path hops `.lines()` / `.split(sep)`
// (record-path.ts): the exact split results, walking on from a split (index,
// length, join), and the run-time failure for an empty separator held by a name.
// End-to-end positions and validator rules live in src/transpile/string-split.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { parseFieldPath, readRecordValue, resolveIndexNames, splitLines } from "./record-path";

/** Read `path` against a scope holding the string `s` as the text binding `s`. */
function readText(s: string, path: string, vars: [string, string][] = []): unknown {
  const scope = { vars: new Map<string, string>([["s", s], ...vars]) };
  const { base, hops } = parseFieldPath(path);
  return readRecordValue(scope, base, resolveIndexNames(hops, (n) => scope.vars.get(n)));
}

test("lines(): \\n and \\r\\n endings, one trailing newline dropped, empty string, interior empty lines", () => {
  assert.deepEqual(splitLines("a\nb\n"), ["a", "b"]);
  assert.deepEqual(splitLines("a\r\nb\r\n"), ["a", "b"]);
  assert.deepEqual(splitLines("a\r\nb"), ["a", "b"]);
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("a\n\nb"), ["a", "", "b"]);
  // Only ONE trailing newline is dropped; a second one is an empty last line.
  assert.deepEqual(splitLines("a\nb\n\n"), ["a", "b", ""]);
  // The text is split as is, never parsed as JSON.
  assert.deepEqual(splitLines('["x","y"]'), ['["x","y"]']);
});

test("a string binding read through .lines() / .split(sep) walks on (index, length, join)", () => {
  assert.deepEqual(readText("a\r\nb\r\n", "s.lines()"), ["a", "b"]);
  assert.deepEqual(readText("a,,b", 's.split(",")'), ["a", "", "b"]);
  assert.deepEqual(readText("", 's.split(",")'), [""]);
  assert.deepEqual(readText("", "s.lines()"), []);
  assert.equal(readText("a\nb\n", "s.lines()[1]"), "b");
  assert.equal(readText("a\nb\n", "s.lines()[5]"), undefined);
  assert.equal(readText("a\nb\nc", "s.lines().length"), 3);
  assert.equal(readText("a\nb", 's.lines().join(", ")'), "a, b");
  assert.deepEqual(readText("x::y", "s.split(sep)", [["sep", "::"]]), ["x", "y"]);
});

test("split(name) with an empty separator throws when the name resolves", () => {
  assert.throws(() => readText("a,b", "s.split(sep)", [["sep", ""]]), /\.split\(sep\): the separator "sep" is empty/);
});

test("lines(): a lone \\r is not a line ending and is kept, even at the very end", () => {
  assert.deepEqual(splitLines("a\r"), ["a\r"]);
  assert.deepEqual(splitLines("\r"), ["\r"]);
  assert.deepEqual(splitLines("a\rb\nc\r"), ["a\rb", "c\r"]);
  assert.deepEqual(splitLines("a\r\r\n"), ["a\r"]);
  // `\r\n` is one ending; a trailing `\r\n` is the one dropped trailing newline.
  assert.deepEqual(splitLines("a\r\nb\r\n"), ["a", "b"]);
  assert.deepEqual(splitLines("a\n\n"), ["a", ""]);
  assert.deepEqual(splitLines("\n"), [""]);
});

test("lines() / split(sep): unicode text, multi-character and regex-special separators split literally", () => {
  assert.deepEqual(splitLines("zażółć\n🙂 gęślą\n"), ["zażółć", "🙂 gęślą"]);
  assert.deepEqual(readText("a🙂b🙂", 's.split("🙂")'), ["a", "b", ""]);
  assert.deepEqual(readText("::a::b::", 's.split("::")'), ["", "a", "b", ""]);
  assert.deepEqual(readText("a.b.c", 's.split(".")'), ["a", "b", "c"]);
  assert.deepEqual(readText("a|b", 's.split("|")'), ["a", "b"]);
  assert.deepEqual(readText("a.*b", 's.split(".*")'), ["a", "b"]);
  assert.deepEqual(readText("abc", 's.split(".")'), ["abc"]);
});

test("lines() / split(sep) on a very large string stay linear", () => {
  const big = "line\r\n".repeat(1_000_000);
  const started = Date.now();
  assert.equal(splitLines(big).length, 1_000_000);
  assert.equal((readText(big, 's.split("\\n")') as string[]).length, 1_000_001);
  // Generous bound: linear work is well under a second; quadratic work never ends.
  assert.ok(Date.now() - started < 10_000);
});
