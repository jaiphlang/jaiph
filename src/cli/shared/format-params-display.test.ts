import test from "node:test";
import assert from "node:assert/strict";
import {
  buildStepDisplayParamPairs,
  formatNamedParamsForDisplay,
  normalizeParamValue,
} from "./format-params.js";

test("formatNamedParamsForDisplay shows key=value pairs", () => {
  const params: Array<[string, string]> = [
    ["role", "role=refactorer"],
    ["task", "task=Fix the bug in auth"],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.equal(result, ' (role="refactorer", task="Fix the bug in auth")');
});

test("formatNamedParamsForDisplay shows positional numeric keys without $ prefix", () => {
  const params: Array<[string, string]> = [
    ["1", "1=Alice"],
    ["2", "2=Bob"],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.equal(result, ' (1="Alice", 2="Bob")');
});

test("formatNamedParamsForDisplay filters empty values", () => {
  const params: Array<[string, string]> = [
    ["role", "role=engineer"],
    ["empty", "empty="],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.equal(result, ' (role="engineer")');
});

test("formatNamedParamsForDisplay truncates long values", () => {
  const params: Array<[string, string]> = [
    ["task", "task=" + "A".repeat(50)],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.equal(result, ` (task="${"A".repeat(32)}...")`);
});

test("formatNamedParamsForDisplay caps total length", () => {
  const params: Array<[string, string]> = [
    ["role", "role=engineer"],
    ["task", "task=Some very long task description here"],
  ];
  const result = formatNamedParamsForDisplay(params, { capTotalLength: 30 });
  assert.equal(result.length <= 30, true);
  assert.ok(result.endsWith("..."));
});

test("formatNamedParamsForDisplay converts argN keys to N", () => {
  const params: Array<[string, string]> = [
    ["arg1", "Alice"],
    ["arg2", "Bob"],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.equal(result, ' (1="Alice", 2="Bob")');
});

test("formatNamedParamsForDisplay normalizes newlines in values", () => {
  const params: Array<[string, string]> = [
    ["role", "role=<role>\nYou are a pragmatic engineer.\nBe concise."],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.equal(result, ' (role="<role> You are a pragmatic engin...")');
});

test("normalizeParamValue collapses whitespace and trims", () => {
  assert.equal(normalizeParamValue("hello\nworld"), "hello world");
  assert.equal(normalizeParamValue("  a  b  "), "a b");
  assert.equal(normalizeParamValue("\n\n\n"), "");
  assert.equal(normalizeParamValue("simple"), "simple");
});

test("buildStepDisplayParamPairs uses declared names when arity matches", () => {
  assert.deepEqual(buildStepDisplayParamPairs(["x"], ["name"]), [["name", "x"]]);
  assert.deepEqual(buildStepDisplayParamPairs(["a", "b"], ["u", "v"]), [
    ["u", "a"],
    ["v", "b"],
  ]);
});

test("formatNamedParamsForDisplay does not produce backslash-quote escaping", () => {
  const params: Array<[string, string]> = [
    ["message", 'Found 3 issues in "auth" module'],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.ok(!result.includes('\\"'), "no backslash-quote escaping in display output");
  assert.ok(result.includes('"auth"'), "inner quotes pass through for readability");
  assert.equal(result, ' (message="Found 3 issues in "auth" module")');
});

test("buildStepDisplayParamPairs falls back to numeric or argN positional keys", () => {
  assert.deepEqual(buildStepDisplayParamPairs(["x"], undefined, { positionalStyle: "numeric" }), [["1", "x"]]);
  assert.deepEqual(buildStepDisplayParamPairs(["x"], [], { positionalStyle: "numeric" }), [["1", "x"]]);
  assert.deepEqual(buildStepDisplayParamPairs(["x"], undefined, { positionalStyle: "argN" }), [["arg1", "x"]]);
});

test("formatNamedParamsForDisplay strips terminal control sequences from values", () => {
  // A caller/model param value carrying OSC 52 (clipboard) and a cursor-up CSI.
  const params: Array<[string, string]> = [
    ["task", "task=do \x1b]52;c;QUJDRA==\x07\x1b[3Athis"],
  ];
  const result = formatNamedParamsForDisplay(params);
  assert.ok(!/[\x1b\x80-\x9f]/.test(result), "no ESC or C1 byte reaches the operator's terminal");
  assert.equal(result, ' (task="do this")');
});
