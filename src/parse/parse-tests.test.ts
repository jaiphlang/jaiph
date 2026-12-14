import test from "node:test";
import assert from "node:assert/strict";
import { parseTestBlock } from "./tests";
import { BodyCursor } from "./body-cursor";

/** The cursor over `lines` and the position of 0-based line `idx`. */
function src(lines: string[], idx: number, filePath = "test.jh"): [BodyCursor, number] {
  return [BodyCursor.of(filePath, lines.join("\n")), lines.slice(0, idx).reduce((n, l) => n + l.length + 1, 0)];
}

// === parseTestBlock: header ===

test("parseTestBlock: parses basic test block header", () => {
  const lines = [
    'test "my test" {',
    '  lib.greet()',
    '}',
  ];
  const { testBlock, next } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.description, "my test");
  assert.equal(testBlock.loc.line, 1);
  assert.equal(next, src(lines, 3)[1]);
});

test("parseTestBlock: rejects malformed header", () => {
  const lines = ["test missing_brace"];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /test block must match/,
  );
});

test("parseTestBlock: unterminated block throws", () => {
  const lines = [
    'test "open" {',
    '  lib.greet()',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /unterminated test block/,
  );
});

// === parseTestBlock: mock prompt (simple) ===

test("parseTestBlock: parses mock prompt with double-quoted string", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt "response text"',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 1);
  assert.equal(testBlock.steps[0].type, "test_mock_prompt");
  if (testBlock.steps[0].type === "test_mock_prompt") {
    assert.equal(testBlock.steps[0].response, "response text");
  }
});

test("parseTestBlock: rejects mock prompt with single-quoted string", () => {
  const lines = [
    'test "t1" {',
    "  mock prompt 'response text'",
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /single-quoted strings are not supported/,
  );
});

test("parseTestBlock: rejects text after a mock prompt string response", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt "a" x',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /mock prompt must be: mock prompt/,
  );
});

test("parseTestBlock: rejects text after a mock prompt const response", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt resp x',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /mock prompt must be: mock prompt/,
  );
});

// === parseTestBlock: mock prompt block (match arms) ===

test("parseTestBlock: parses mock prompt block with string literal and wildcard", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt {',
    '    "hello" => "world"',
    '    _ => "default"',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 1);
  assert.equal(testBlock.steps[0].type, "test_mock_prompt_block");
  if (testBlock.steps[0].type === "test_mock_prompt_block") {
    assert.equal(testBlock.steps[0].arms.length, 2);
    assert.deepEqual(testBlock.steps[0].arms[0].pattern, { kind: "string_literal", value: "hello" });
    assert.deepEqual(testBlock.steps[0].arms[0].body, { kind: "literal", raw: '"world"' });
    assert.deepEqual(testBlock.steps[0].arms[1].pattern, { kind: "wildcard" });
    assert.deepEqual(testBlock.steps[0].arms[1].body, { kind: "literal", raw: '"default"' });
  }
});

test("parseTestBlock: parses mock prompt block with regex and multiple arms", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt {',
    '    "a" => "ra"',
    '    /b+/ => "rb"',
    '    _ => "default"',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_mock_prompt_block");
  if (testBlock.steps[0].type === "test_mock_prompt_block") {
    assert.equal(testBlock.steps[0].arms.length, 3);
    assert.deepEqual(testBlock.steps[0].arms[0].pattern, { kind: "string_literal", value: "a" });
    assert.deepEqual(testBlock.steps[0].arms[1].pattern, { kind: "regex", source: "b+" });
    assert.deepEqual(testBlock.steps[0].arms[2].pattern, { kind: "wildcard" });
  }
});

test("parseTestBlock: parses compact one-line mock prompt block, comma in string stays one arm", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt { "a" => "x, y", _ => "z" }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 1);
  assert.equal(testBlock.steps[0].type, "test_mock_prompt_block");
  if (testBlock.steps[0].type === "test_mock_prompt_block") {
    assert.equal(testBlock.steps[0].arms.length, 2);
    assert.deepEqual(testBlock.steps[0].arms[0].pattern, { kind: "string_literal", value: "a" });
    assert.deepEqual(testBlock.steps[0].arms[0].body, { kind: "literal", raw: '"x, y"' });
    assert.deepEqual(testBlock.steps[0].arms[1].pattern, { kind: "wildcard" });
    assert.deepEqual(testBlock.steps[0].arms[1].body, { kind: "literal", raw: '"z"' });
  }
});

test("parseTestBlock: compact one-line mock prompt block keeps a call arm with a comma as one arm", () => {
  const lines = [
    'test "t1" {',
    '  mock prompt { "a" => f(x, y), _ => "z" }',
    "}",
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 1);
  assert.equal(testBlock.steps[0].type, "test_mock_prompt_block");
  if (testBlock.steps[0].type === "test_mock_prompt_block") {
    assert.equal(testBlock.steps[0].compact, true);
    assert.equal(testBlock.steps[0].arms.length, 2);
    assert.deepEqual(testBlock.steps[0].arms[0].pattern, { kind: "string_literal", value: "a" });
    {
      const b = testBlock.steps[0].arms[0].body;
      assert.equal(b.kind, "call");
      if (b.kind === "call") {
        assert.equal(b.callee.value, "f");
        assert.deepEqual(b.args, [{ kind: "var", name: "x" }, { kind: "var", name: "y" }]);
      }
    }
    assert.deepEqual(testBlock.steps[0].arms[1].pattern, { kind: "wildcard" });
    assert.deepEqual(testBlock.steps[0].arms[1].body, { kind: "literal", raw: '"z"' });
  }
});

test("parseTestBlock: multiline mock prompt block is not marked compact", () => {
  const lines = [
    'test "t1" {',
    "  mock prompt {",
    '    "a" => "x"',
    '    _ => "z"',
    "  }",
    "}",
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_mock_prompt_block");
  if (testBlock.steps[0].type === "test_mock_prompt_block") {
    assert.equal(testBlock.steps[0].compact, undefined);
  }
});

// === parseTestBlock: mock symbol blocks ===

test("parseTestBlock: parses mock def block with parens", () => {
  const lines = [
    'test "t1" {',
    '  mock def lib.greet() {',
    '    return "mocked"',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 1);
  assert.equal(testBlock.steps[0].type, "test_mock_def");
  if (testBlock.steps[0].type === "test_mock_def") {
    assert.equal(testBlock.steps[0].ref, "lib.greet");
    assert.deepEqual(testBlock.steps[0].params, []);
    assert.equal(testBlock.steps[0].steps.length, 1);
  }
});

test("parseTestBlock: parses mock def with named params", () => {
  const lines = [
    'test "t1" {',
    '  mock def lib.deploy(target, version) {',
    '    log "mock deploy"',
    '    return "deployed"',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  if (testBlock.steps[0].type === "test_mock_def") {
    assert.deepEqual(testBlock.steps[0].params, ["target", "version"]);
    assert.equal(testBlock.steps[0].steps.length, 2);
  }
});

test("parseTestBlock: parses mock def block with parens", () => {
  const lines = [
    'test "t1" {',
    '  mock def lib.check() {',
    '    return "ok"',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_mock_def");
  if (testBlock.steps[0].type === "test_mock_def") {
    assert.deepEqual(testBlock.steps[0].params, []);
  }
});

test("parseTestBlock: parses mock script block with parens", () => {
  const lines = [
    'test "t1" {',
    '  mock script my_script() {',
    '    echo hi',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_mock_script");
  if (testBlock.steps[0].type === "test_mock_script") {
    assert.equal(testBlock.steps[0].ref, "my_script");
    assert.deepEqual(testBlock.steps[0].params, []);
  }
});

test("parseTestBlock: mock script with named params", () => {
  const lines = [
    'test "t1" {',
    '  mock script lib.helper(dir) {',
    '    echo "a.ts"',
    '  }',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  if (testBlock.steps[0].type === "test_mock_script") {
    assert.deepEqual(testBlock.steps[0].params, ["dir"]);
  }
});

test("parseTestBlock: rejects mock function (legacy)", () => {
  const lines = [
    'test "t1" {',
    '  mock function my_func {',
    '  }',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /mock function.*no longer supported/,
  );
});

test("parseTestBlock: rejects mock def without parens", () => {
  const lines = [
    'test "t1" {',
    '  mock def lib.greet {',
    '    return "mocked"',
    '  }',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /mock def requires parentheses/,
  );
});

test("parseTestBlock: rejects mock def without parens", () => {
  const lines = [
    'test "t1" {',
    '  mock def lib.check {',
    '    return "ok"',
    '  }',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /mock def requires parentheses/,
  );
});

test("parseTestBlock: rejects mock script without parens", () => {
  const lines = [
    'test "t1" {',
    '  mock script lib.helper {',
    '    echo hi',
    '  }',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /mock script requires parentheses/,
  );
});

// === parseTestBlock: assertions (snake_case) ===

test("parseTestBlock: parses expect_contain", () => {
  const lines = [
    'test "t1" {',
    '  expect_contain result "expected text"',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_expect_contain");
  if (testBlock.steps[0].type === "test_expect_contain") {
    assert.equal(testBlock.steps[0].variable, "result");
    assert.equal(testBlock.steps[0].substring, "expected text");
  }
});

test("parseTestBlock: parses expect_not_contain", () => {
  const lines = [
    'test "t1" {',
    '  expect_not_contain result "bad text"',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_expect_not_contain");
  if (testBlock.steps[0].type === "test_expect_not_contain") {
    assert.equal(testBlock.steps[0].variable, "result");
    assert.equal(testBlock.steps[0].substring, "bad text");
  }
});

test("parseTestBlock: parses expect_equal", () => {
  const lines = [
    'test "t1" {',
    '  expect_equal result "exact value"',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_expect_equal");
  if (testBlock.steps[0].type === "test_expect_equal") {
    assert.equal(testBlock.steps[0].variable, "result");
    assert.equal(testBlock.steps[0].expected, "exact value");
  }
});

test("parseTestBlock: parses test-scope `const NAME = \"literal\"` binding", () => {
  const lines = [
    'test "t1" {',
    '  const expected = "Hello Alice!"',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_const");
  if (testBlock.steps[0].type === "test_const") {
    assert.equal(testBlock.steps[0].name, "expected");
    assert.equal(testBlock.steps[0].value, "Hello Alice!");
  }
});

test("parseTestBlock: parses `mock prompt <ident>` as a const reference", () => {
  const lines = [
    'test "t1" {',
    '  const r = "ok"',
    '  mock prompt r',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[1].type, "test_mock_prompt");
  if (testBlock.steps[1].type === "test_mock_prompt") {
    assert.equal(testBlock.steps[1].response, "");
    assert.equal(testBlock.steps[1].responseVar, "r");
  }
});

test("parseTestBlock: parses `expect_equal var <ident>` as a const reference", () => {
  const lines = [
    'test "t1" {',
    '  const expected = "x"',
    '  expect_equal response expected',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[1].type, "test_expect_equal");
  if (testBlock.steps[1].type === "test_expect_equal") {
    assert.equal(testBlock.steps[1].variable, "response");
    assert.equal(testBlock.steps[1].expected, "");
    assert.equal(testBlock.steps[1].expectedVar, "expected");
  }
});

test("parseTestBlock: parses `expect_contain` and `expect_not_contain` with const reference", () => {
  const lines = [
    'test "t1" {',
    '  const sub = "hello"',
    '  expect_contain response sub',
    '  expect_not_contain response sub',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[1].type, "test_expect_contain");
  if (testBlock.steps[1].type === "test_expect_contain") {
    assert.equal(testBlock.steps[1].substringVar, "sub");
  }
  assert.equal(testBlock.steps[2].type, "test_expect_not_contain");
  if (testBlock.steps[2].type === "test_expect_not_contain") {
    assert.equal(testBlock.steps[2].substringVar, "sub");
  }
});

test("parseTestBlock: rejects old camelCase expectContain", () => {
  const lines = [
    'test "t1" {',
    '  expectContain result "text"',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /camelCase assertions are no longer supported/,
  );
});

test("parseTestBlock: rejects old camelCase expectEqual", () => {
  const lines = [
    'test "t1" {',
    '  expectEqual result "text"',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /camelCase assertions are no longer supported/,
  );
});

// === parseTestBlock: def execution(new syntax) ===

test("parseTestBlock: parses const capture with run", () => {
  const lines = [
    'test "t1" {',
    '  const result = lib.greet()',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_run_def");
  if (testBlock.steps[0].type === "test_run_def") {
    assert.equal(testBlock.steps[0].captureName, "result");
    assert.equal(testBlock.steps[0].defRef, "lib.greet");
  }
});

test("parseTestBlock: parses const capture with run and args", () => {
  const lines = [
    'test "t1" {',
    '  const result = lib.greet("world")',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  if (testBlock.steps[0].type === "test_run_def") {
    assert.deepEqual(testBlock.steps[0].args, [{ kind: "literal", raw: '"world"' }]);
  }
});

test("parseTestBlock: parses const capture with allow_failure", () => {
  const lines = [
    'test "t1" {',
    '  const result = lib.greet() allow_failure',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  if (testBlock.steps[0].type === "test_run_def") {
    assert.equal(testBlock.steps[0].allowFailure, true);
  }
});

test("parseTestBlock: parses run without capture", () => {
  const lines = [
    'test "t1" {',
    '  lib.greet()',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps[0].type, "test_run_def");
  if (testBlock.steps[0].type === "test_run_def") {
    assert.equal(testBlock.steps[0].defRef, "lib.greet");
    assert.equal(testBlock.steps[0].captureName, undefined);
  }
});

test("parseTestBlock: parses run with args", () => {
  const lines = [
    'test "t1" {',
    '  lib.greet("Alice")',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  if (testBlock.steps[0].type === "test_run_def") {
    assert.deepEqual(testBlock.steps[0].args, [{ kind: "literal", raw: '"Alice"' }]);
  }
});

test("parseTestBlock: parses run with multiple args", () => {
  const lines = [
    'test "t1" {',
    '  lib.deploy("prod", "v2")',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  if (testBlock.steps[0].type === "test_run_def") {
    assert.deepEqual(testBlock.steps[0].args, [
      { kind: "literal", raw: '"prod"' },
      { kind: "literal", raw: '"v2"' },
    ]);
  }
});

// === parseTestBlock: old syntax rejection ===

test("parseTestBlock: rejects bare assignment without const/run", () => {
  const lines = [
    'test "t1" {',
    '  result = lib.greet',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /use "const/,
  );
});

test("parseTestBlock: rejects bare workflow call without run", () => {
  const lines = [
    'test "t1" {',
    '  lib.greet',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /to call a def in tests/,
  );
});

test("parseTestBlock: unrecognized line is E_PARSE", () => {
  const lines = [
    'test "t1" {',
    '  echo "hello world"',
    '}',
  ];
  assert.throws(
    () => parseTestBlock(...src(lines, 0)),
    /unrecognized test step/,
  );
});

// === parseTestBlock: comments and empty lines ===

test("parseTestBlock: preserves comments and blank lines as steps", () => {
  const lines = [
    'test "t1" {',
    '',
    '  # this is a comment',
    '  lib.greet()',
    '',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 3);
  assert.equal(testBlock.steps[0].type, "comment");
  assert.equal(testBlock.steps[1].type, "test_run_def");
  assert.equal(testBlock.steps[2].type, "blank_line");
});

// === parseTestBlock: multiple steps ===

test("parseTestBlock: parses multiple steps", () => {
  const lines = [
    'test "multi" {',
    '  mock prompt "yes"',
    '  const result = lib.ask()',
    '  expect_contain result "yes"',
    '}',
  ];
  const { testBlock, next } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.steps.length, 3);
  assert.equal(testBlock.steps[0].type, "test_mock_prompt");
  assert.equal(testBlock.steps[1].type, "test_run_def");
  assert.equal(testBlock.steps[2].type, "test_expect_contain");
  assert.equal(next, src(lines, 5)[1]);
});

// === parseTestBlock: escaped description ===

test("parseTestBlock: handles escaped quotes in description", () => {
  const lines = [
    'test "test \\"quoted\\" name" {',
    '}',
  ];
  const { testBlock } = parseTestBlock(...src(lines, 0));
  assert.equal(testBlock.description, 'test "quoted" name');
});
