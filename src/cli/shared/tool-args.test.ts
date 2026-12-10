import test from "node:test";
import assert from "node:assert/strict";
import { validateToolArgs, positionalToolArgs, MAX_TOOL_ARG_BYTES } from "./tool-args";
import { ABSENT_ARG } from "../../runtime";
import type { McpToolSpec } from "./mcp-tools";
import type { TypeExpr } from "../../prompt-schema";

// rule 3 of the MCP/serve typed-schema work: a typed parameter accepts a JSON
// value of its shape (or a string holding that JSON); an untyped parameter takes
// a string; an optional parameter may be omitted. Coercion to the entry def's
// JSON text happens here; the declared-type check runs later (checkEntryArg).

function spec(over: Partial<McpToolSpec>): McpToolSpec {
  return {
    name: "t",
    def: "t",
    description: "",
    params: over.params ?? [],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    ...over,
  };
}

const POINT: TypeExpr = { kind: "record", fields: [{ name: "x", optional: false, type: { kind: "scalar", type: "number" } }] };

test("a typed record parameter accepts a native object, serialised to JSON text", () => {
  const s = spec({ params: ["p"], paramTypes: { p: POINT } });
  const r = validateToolArgs(s, { p: { x: 1 } });
  assert.ok(r.ok);
  assert.deepEqual(r.args, { p: '{"x":1}' });
});

test("a typed record parameter also accepts a string already holding that JSON", () => {
  const s = spec({ params: ["p"], paramTypes: { p: POINT } });
  const r = validateToolArgs(s, { p: '{"x":1}' });
  assert.ok(r.ok);
  assert.deepEqual(r.args, { p: '{"x":1}' }); // identical text → identical canonical result
});

test("a string/enum parameter takes a plain string as the value, not as JSON text", () => {
  const s = spec({
    params: ["label", "status"],
    paramTypes: {
      label: { kind: "scalar", type: "string" },
      status: { kind: "enum", values: ["ok", "bad"] },
    },
  });
  const r = validateToolArgs(s, { label: "hi", status: "ok" });
  assert.ok(r.ok);
  // The wire form of a string / enum value is the raw text, matching `jaiph run`.
  assert.deepEqual(r.args, { label: "hi", status: "ok" });
});

test("a number/boolean parameter accepts a native value", () => {
  const s = spec({ params: ["n", "b"], paramTypes: { n: { kind: "scalar", type: "number" }, b: { kind: "scalar", type: "boolean" } } });
  const r = validateToolArgs(s, { n: 42, b: true });
  assert.ok(r.ok);
  assert.deepEqual(r.args, { n: "42", b: "true" });
});

test("an untyped parameter still requires a string", () => {
  const s = spec({ params: ["name"] });
  assert.deepEqual(validateToolArgs(s, { name: "x" }), { ok: true, args: { name: "x" } });
  const bad = validateToolArgs(s, { name: 5 });
  assert.deepEqual(bad, { ok: false, kind: "missing", names: ["name"] });
});

test("an optional parameter may be omitted (or null) and is left out of the args", () => {
  const s = spec({ params: ["p", "note"], paramTypes: { p: POINT, note: { kind: "scalar", type: "string" } }, optionalParams: ["note"] });
  assert.deepEqual(validateToolArgs(s, { p: { x: 1 } }), { ok: true, args: { p: '{"x":1}' } });
  assert.deepEqual(validateToolArgs(s, { p: { x: 1 }, note: null }), { ok: true, args: { p: '{"x":1}' } });
});

test("a missing required parameter and an unexpected key are reported", () => {
  const s = spec({ params: ["p"], paramTypes: { p: POINT } });
  assert.deepEqual(validateToolArgs(s, {}), { ok: false, kind: "missing", names: ["p"] });
  assert.deepEqual(validateToolArgs(s, { p: { x: 1 }, extra: 1 }), { ok: false, kind: "unexpected", names: ["extra"] });
});

test("a declared-type mismatch is a type error carrying the argument message", () => {
  const s = spec({ params: ["p"], paramTypes: { p: POINT } });
  const r = validateToolArgs(s, { p: { x: "not a number" } });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
  assert.ok(r.kind === "type" && r.message.startsWith('argument "p": '), r.kind === "type" ? r.message : "");
});

test("positionalToolArgs drops a trailing omitted optional (so the entry binds it absent)", () => {
  const s = spec({ params: ["p", "note"], paramTypes: { p: POINT, note: { kind: "scalar", type: "string" } }, optionalParams: ["note"] });
  assert.deepEqual(positionalToolArgs(s, { p: '{"x":1}' }), ['{"x":1}']);
  assert.deepEqual(positionalToolArgs(s, { p: '{"x":1}', note: "hi" }), ['{"x":1}', "hi"]);
});

test("a defaulted parameter may be omitted and is left out of the args (the run applies the default)", () => {
  const s = spec({
    params: ["name", "who"],
    paramTypes: { who: { kind: "scalar", type: "string" } },
    defaultParams: ["who"],
  });
  assert.deepEqual(validateToolArgs(s, { name: "x" }), { ok: true, args: { name: "x" } });
  // Trailing defaulted param omitted → dropped from the argv, so the entry applies
  // the default from a short argv.
  assert.deepEqual(positionalToolArgs(s, { name: "x" }), ["x"]);
  // Present → used as is.
  assert.deepEqual(positionalToolArgs(s, { name: "x", who: "Ann" }), ["x", "Ann"]);
});

test("positionalToolArgs marks a non-trailing omitted optional absent, never \"\"", () => {
  const s = spec({
    params: ["note", "target"],
    paramTypes: { note: { kind: "scalar", type: "string" }, target: { kind: "scalar", type: "string" } },
    optionalParams: ["note"],
  });
  // `note` omitted but `target` present: the middle hole is the explicit absent
  // marker, never "" (which is now a present empty string the entry would bind).
  assert.deepEqual(positionalToolArgs(s, { target: "x" }), [ABSENT_ARG, "x"]);
});

test("an optional string? parameter given \"\" is a present empty string, not absent (rule 5)", () => {
  const s = spec({ params: ["p", "note"], paramTypes: { p: POINT, note: { kind: "scalar", type: "string" } }, optionalParams: ["note"] });
  const r = validateToolArgs(s, { p: { x: 1 }, note: "" });
  assert.ok(r.ok);
  // A string value wires as raw text, so a present empty string is the empty slot.
  assert.deepEqual(r.args, { p: '{"x":1}', note: "" });
  // `note` is present (in the args map), so the positional is kept, not dropped.
  assert.deepEqual(positionalToolArgs(s, r.args), ['{"x":1}', ""]);
});

test("an optional record parameter given \"\" is a type error (strict JSON, rule 5)", () => {
  const s = spec({ params: ["p"], paramTypes: { p: POINT }, optionalParams: ["p"] });
  const r = validateToolArgs(s, { p: "" });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
});

// Security: argv cannot carry a NUL byte, and an entry over Linux's MAX_ARG_STRLEN
// (128 KiB) makes `spawn` throw. Reject both here — before any temp file — so the
// failure is a clean protocol error (REST 400 / MCP tool error), not a crash.

test("an untyped parameter with a NUL byte is a type error (argv cannot carry NUL)", () => {
  const s = spec({ params: ["name"] });
  const r = validateToolArgs(s, { name: "a\u0000b" });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
  assert.match((r as { message: string }).message, /argument "name": must not contain a NUL byte/);
});

test("a typed string parameter with a NUL byte is a type error", () => {
  const s = spec({ params: ["label"], paramTypes: { label: { kind: "scalar", type: "string" } } });
  const r = validateToolArgs(s, { label: "x\u0000y" });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
  // The strict entry check rejects a NUL in a typed string first; either way it
  // is a `type` failure naming NUL, never a value that reaches `spawn`.
  assert.match((r as { message: string }).message, /argument "label": .*NUL/);
});

test("an untyped parameter over the per-argument byte limit is a type error", () => {
  const s = spec({ params: ["name"] });
  const r = validateToolArgs(s, { name: "a".repeat(MAX_TOOL_ARG_BYTES + 1) });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
  assert.match((r as { message: string }).message, /must be at most \d+ bytes/);
});

test("a value exactly at the per-argument byte limit is accepted", () => {
  const s = spec({ params: ["name"] });
  const r = validateToolArgs(s, { name: "a".repeat(MAX_TOOL_ARG_BYTES) });
  assert.ok(r.ok);
});

// Security: the reserved absent-argument marker is the host's own out-of-band
// "argument omitted" signal. A caller must never supply it as data (it would
// forge an omitted argument on the wire), so both REST and MCP reject it here
// before any run starts — a `type` failure each transport surfaces as 400 / tool error.

test("an untyped parameter equal to the absent-argument marker is a type error", () => {
  const s = spec({ params: ["name"] });
  const r = validateToolArgs(s, { name: ABSENT_ARG });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
  assert.match((r as { message: string }).message, /argument "name": must not be the reserved absent-argument marker/);
});

test("a typed string parameter equal to the absent-argument marker is a type error", () => {
  const s = spec({ params: ["label"], paramTypes: { label: { kind: "scalar", type: "string" } } });
  const r = validateToolArgs(s, { label: ABSENT_ARG });
  assert.ok(!r.ok);
  assert.equal(r.kind, "type");
  assert.match((r as { message: string }).message, /argument "label": must not be the reserved absent-argument marker/);
});
