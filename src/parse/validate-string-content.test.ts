import test from "node:test";
import assert from "node:assert/strict";
import { extractInlineCaptures, scanInlineCaptures } from "./validate-string-content";

test("extractInlineCaptures pulls call refs", () => {
  const result = extractInlineCaptures("prefix ${greet(world)} mid ${check()} suffix");
  assert.deepEqual(
    result.map((c) => ({ ref: c.ref })),
    [
      { ref: "greet" },
      { ref: "check" },
    ],
  );
});

test("extractInlineCaptures returns empty for plain interpolation", () => {
  assert.deepEqual(extractInlineCaptures("hello ${name} world"), []);
});

test("scanInlineCaptures reports span and parsed call for each capture", () => {
  const content = "a ${greet(world)} b ${check()} c";
  const matches = scanInlineCaptures(content);
  assert.equal(matches.length, 2);
  // First capture: span covers the whole `${greet(world)}`, ref + typed arg parsed.
  assert.equal(content.slice(matches[0].index, matches[0].index + matches[0].length), "${greet(world)}");
  assert.equal(matches[0].ref, "greet");
  assert.deepEqual(matches[0].args, [{ kind: "var", name: "world" }]);
  assert.equal(matches[1].ref, "check");
  assert.equal(matches[1].args, undefined);
});

test("scanInlineCaptures marks an unparseable call ref null", () => {
  // Three-dot ref is not a valid call head; the runtime leaves it as text.
  const matches = scanInlineCaptures("x ${a.b.c()} y");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].ref, null);
  assert.equal(matches[0].body, "a.b.c()");
});

test("scanInlineCaptures skips an escaped \\${ref()} capture", () => {
  // `\${greet()}` is a literal `${greet()}`, not a capture to execute.
  assert.deepEqual(scanInlineCaptures("a \\${greet()} b"), []);
});
