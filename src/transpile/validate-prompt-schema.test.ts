import test from "node:test";
import assert from "node:assert/strict";
import { validatePromptStepReturns } from "./validate-prompt-schema";

// The returns type grammar itself is tested in src/parse/type-expr.test.ts.

// --- validatePromptStepReturns ---

test("validatePromptStepReturns: no error when no returns", () => {
  validatePromptStepReturns(
    { loc: { line: 1, col: 1 } },
    undefined,
    "test.jh",
  );
});

test("validatePromptStepReturns: no error when returns with capture", () => {
  validatePromptStepReturns(
    { returns: { kind: "record", fields: [{ name: "name", type: { kind: "scalar", type: "string" } }] }, loc: { line: 1, col: 1 } },
    "result",
    "test.jh",
  );
});

test("validatePromptStepReturns: rejects returns without capture", () => {
  assert.throws(
    () => validatePromptStepReturns(
      { returns: { kind: "record", fields: [{ name: "name", type: { kind: "scalar", type: "string" } }] }, loc: { line: 1, col: 1 } },
      undefined,
      "test.jh",
    ),
    /must capture to a variable/,
  );
});
