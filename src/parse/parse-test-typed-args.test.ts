import test from "node:test";
import assert from "node:assert/strict";
import { parseTestBlock } from "./tests";
import { BodyCursor } from "./body-cursor";
import type { TestStepDef } from "../types";

// Test-step calls take the same argument forms as a call in a def body, and a
// test `const` may read a field path of an earlier binding.

/** The steps of a one-block test file whose body is `body`. */
function steps(...body: string[]): TestStepDef[] {
  const text = ['test "t" {', ...body.map((l) => `  ${l}`), "}"].join("\n");
  return parseTestBlock(BodyCursor.of("t.test.jh", text), 0).testBlock.steps;
}

test("test call: a quoted argument keeps `(`, `)` and `,` inside", () => {
  const [step] = steps('const r = usage.claude_from_text("Current week (all models): 1% used, ok)", "b")');
  assert.deepEqual(step, {
    type: "test_run_def",
    defRef: "usage.claude_from_text",
    args: [
      { kind: "literal", raw: '"Current week (all models): 1% used, ok)"' },
      { kind: "literal", raw: '"b"' },
    ],
    captureName: "r",
    loc: { line: 2, col: 3 },
  });
});

test("test call: a quoted argument with parentheses, then allow_failure", () => {
  const [step] = steps('m.f("(a)") allow_failure');
  assert.equal(step!.type, "test_run_def");
  if (step!.type !== "test_run_def") return;
  assert.deepEqual(step.args, [{ kind: "literal", raw: '"(a)"' }]);
  assert.equal(step.allowFailure, true);
});

test("test call: a bare identifier argument is a var", () => {
  const [step] = steps("m.f(sample)");
  assert.equal(step!.type === "test_run_def" && step.args?.[0]?.kind, "var");
});

test("test call: a record / array literal argument is a data literal", () => {
  const [step] = steps('const out = agents.has_capacity([{ provider: "claude", logged_in: true }])');
  assert.equal(step!.type, "test_run_def");
  if (step!.type !== "test_run_def") return;
  const arg = step.args?.[0];
  assert.equal(arg?.kind, "record_lit");
  assert.equal(arg?.kind === "record_lit" && arg.value.kind, "array_lit");
});

test("test call: a literal argument over several lines is one step", () => {
  const parsed = steps(
    "const out = agents.has_capacity([",
    '  { provider: "claude", logged_in: true },',
    '  { provider: "codex", logged_in: false },',
    "])",
    'expect_contain out "x"',
  );
  assert.equal(parsed.length, 2);
  const [call, expect] = parsed;
  assert.equal(call!.type, "test_run_def");
  if (call!.type !== "test_run_def") return;
  const arg = call.args?.[0];
  assert.equal(arg?.kind === "record_lit" && arg.value.kind === "array_lit" && arg.value.elements.length, 2);
  assert.equal(expect!.type, "test_expect_contain");
});

test("test call: an unclosed multi-line call is E_PARSE", () => {
  assert.throws(() => steps("m.f([", "  1,"), /unterminated multiline call/);
});

test("test const: a field path read is a test_read", () => {
  assert.deepEqual(steps("const deep = out.tiers.deep")[0], {
    type: "test_read",
    name: "deep",
    value: { kind: "literal", raw: '"${out.tiers.deep}"' },
    loc: { line: 2, col: 3 },
  });
  const [idx, len] = steps('const p = out.picks[0] ?? ""', "const n = out.picks.length");
  assert.equal(idx!.type === "test_read" && idx.value.kind, "coalesce");
  assert.equal(len!.type === "test_read" && len.value.kind === "literal" && len.value.raw, '"${out.picks.length}"');
});

test("test const: other text after `=` is not a step", () => {
  assert.throws(() => steps("const x = a b"), /unrecognized test step/);
});
