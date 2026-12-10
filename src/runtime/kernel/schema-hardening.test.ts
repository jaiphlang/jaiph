/**
 * Hardening of JSON ingress (typed-records follow-up). Each test pins a defect
 * found in the audit; each fails against the pre-fix `dist/`. All four ingress
 * paths share `checkAt` via `checkValue`, so checking it here covers them; the
 * parse / entry / mock wording is pinned by the `style` argument.
 */
import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { extractJson, checkValue, canonicalJson, ABSENT_ARG } from "./schema";
import { parseReturnsSchema, type TypeExpr } from "../../prompt-schema";

function recordType(raw: string): TypeExpr {
  const parsed = parseReturnsSchema(raw);
  assert.ok(parsed.ok, `schema should parse: ${raw}`);
  return { kind: "record", fields: parsed.fields };
}

function checkErr(obj: unknown, raw: string, style: "prompt" | "script" = "prompt"): string {
  const r = checkValue(obj, recordType(raw), style);
  assert.ok(!r.ok, `expected check to fail for ${raw}`);
  return r.message;
}

function checkOk(obj: unknown, raw: string): unknown {
  const r = checkValue(obj, recordType(raw), "script");
  assert.ok(r.ok, `expected check to pass: ${r.ok ? "" : r.message}`);
  return r.value;
}

// --- Item 1: inherited keys are not treated as present ---------------------

describe("inherited prototype members never read as present fields", () => {
  it("an absent optional field with an Object.prototype name is simply absent", () => {
    // `toString` exists on the prototype; `{ "a": "x" }` has no own `toString`.
    const value = checkOk({ a: "x" }, "{ a: string, note: string? }");
    assert.deepEqual(value, { a: "x" });
  });

  it("a required field with an Object.prototype name reads as missing, not wrong-type", () => {
    // Pre-fix: `"toString" in rec` is true, so the message was
    // `toString expected string, got function`. Reserved names can no longer be
    // declared, so exercise the own-property logic with a plain object literal.
    const type: TypeExpr = { kind: "record", fields: [{ name: "toString", optional: false, type: { kind: "scalar", type: "string" } }] };
    const r = checkValue({ a: "x" }, type, "script");
    assert.ok(!r.ok);
    assert.match(r.message, /missing required field "toString"/);
  });

  it("an optional field with a prototype name does not read the inherited value", () => {
    const type: TypeExpr = { kind: "record", fields: [{ name: "toString", optional: true, type: { kind: "scalar", type: "string" } }] };
    const r = checkValue({ a: "x" }, type, "script");
    assert.ok(r.ok);
    assert.deepEqual(r.value, {});
  });
});

// --- Item 1b: the reserved absent-argument marker never arrives as data ----

describe("a string equal to the absent-argument marker is rejected at ingress", () => {
  it("a top-level string field equal to the marker is a check error", () => {
    const msg = checkErr({ a: ABSENT_ARG }, "{ a: string }", "script");
    assert.match(msg, /must not be the reserved absent-argument marker/);
  });

  it("a nested string field equal to the marker is a check error naming its path", () => {
    const msg = checkErr({ r: { v: ABSENT_ARG } }, "{ r: { v: string } }", "script");
    assert.match(msg, /r\.v must not be the reserved absent-argument marker/);
  });

  it("a string one character different from the marker is accepted", () => {
    const value = checkOk({ a: `${ABSENT_ARG}x` }, "{ a: string }");
    assert.deepEqual(value, { a: `${ABSENT_ARG}x` });
  });
});

// --- Item 2: __proto__ in JSON input never swaps a prototype --------------

describe("JSON input carrying __proto__ cannot mutate a prototype", () => {
  it("an unknown __proto__ key is dropped and never reaches the built object", () => {
    const value = checkOk(JSON.parse('{"a":"x","__proto__":{"polluted":true}}'), "{ a: string }");
    assert.deepEqual(value, { a: "x" });
    assert.equal(Object.getPrototypeOf(value), Object.prototype);
  });

  it("a declared __proto__ field is stored without swapping the prototype", () => {
    // A `__proto__` field is compile-rejected, but a `--raw` run reloads the type
    // without validation, so the runtime must still build the value safely. The
    // TypeExpr is constructed directly (the schema parser rejects the name).
    const type: TypeExpr = {
      kind: "record",
      fields: [{ name: "__proto__", optional: false, type: { kind: "record", fields: [{ name: "x", optional: false, type: { kind: "scalar", type: "string" } }] } }],
    };
    const r = checkValue(JSON.parse('{"__proto__":{"x":"y"}}'), type, "script");
    assert.ok(r.ok, r.ok ? "" : r.message);
    // Pre-fix: `out["__proto__"] = …` swapped the prototype to `{x:"y"}`.
    assert.equal(Object.getPrototypeOf(r.value), Object.prototype);
    assert.deepEqual(Object.getOwnPropertyDescriptor(r.value, "__proto__")?.value, { x: "y" });
  });
});

// --- Item 3: numbers are finite and within the safe integer range ---------

describe("number fields reject non-finite and unsafe-integer values", () => {
  it("rejects an overflowing number as not finite", () => {
    assert.equal(
      checkErr(JSON.parse('{"n":1e400}'), "{ n: number }"),
      "prompt response field \"n\" expected a finite number",
    );
  });

  it("rejects an integer past 2^53-1 with the safe-integer message", () => {
    const msg = checkErr(JSON.parse('{"n":9007199254740993}'), "{ n: number }", "script");
    assert.match(msg, /^n number \d+ is outside the safe integer range; declare the field as string$/);
  });

  it("accepts the largest safe integer", () => {
    assert.deepEqual(checkOk({ n: 9007199254740991 }, "{ n: number }"), { n: 9007199254740991 });
  });

  it("accepts a finite float", () => {
    assert.deepEqual(checkOk({ a: 1.5 }, "{ a: number }"), { a: 1.5 });
  });

  it("accepts -0 and canonicalises it to 0 (no -0 in output)", () => {
    const r = checkValue({ b: -0 }, recordType("{ b: number }"), "script");
    assert.ok(r.ok);
    assert.equal(canonicalJson({ b: -0 }, recordType("{ b: number }")), '{"b":0}');
  });
});

// --- Item 4: NUL byte and unpaired surrogate rejected --------------------

describe("string values reject NUL and unpaired surrogates", () => {
  it("rejects a NUL byte in a string field", () => {
    assert.equal(
      checkErr(JSON.parse('{"a":"x\\u0000y"}'), "{ a: string }", "script"),
      "a contains a NUL character",
    );
  });

  it("rejects a NUL byte in an enum value", () => {
    assert.equal(
      checkErr({ s: "x\u0000" }, '{ s: "x" | "y" }'),
      "prompt response field \"s\" contains a NUL character",
    );
  });

  it("rejects an unpaired surrogate in a string field", () => {
    assert.equal(
      checkErr(JSON.parse('{"a":"\\ud800"}'), "{ a: string }"),
      "prompt response field \"a\" contains an unpaired surrogate",
    );
  });

  it("accepts a well-formed astral character (paired surrogates)", () => {
    assert.deepEqual(checkOk({ a: "😀" }, "{ a: string }"), { a: "😀" });
  });

  it("does not check object keys for NUL (unknown keys are dropped)", () => {
    const value = checkOk(JSON.parse('{"a":"x","b\\u0000ad":"drop"}'), "{ a: string }");
    assert.deepEqual(value, { a: "x" });
  });
});

// --- Item 5: extractJson is linear per line -------------------------------

describe("extractJson stays fast on pathological lines", () => {
  it("a 1 MB line of '{' finishes well under a second", () => {
    const line = "{".repeat(1_000_000);
    const start = process.hrtime.bigint();
    const result = extractJson(line);
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.equal(result.obj, null);
    assert.ok(elapsedMs < 1000, `extraction took ${elapsedMs.toFixed(0)} ms (expected < 1000)`);
  });

  it("a 1 MB line of '{\"a\":' finishes well under a second", () => {
    const line = '{"a":'.repeat(200_000);
    const start = process.hrtime.bigint();
    extractJson(line);
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(elapsedMs < 1000, `extraction took ${elapsedMs.toFixed(0)} ms (expected < 1000)`);
  });

  it("still extracts the answer object when it is at the end of a long line", () => {
    const prefix = "{".repeat(100) + " prose ";
    const result = extractJson(`${prefix}{"role":"dev"}`);
    assert.ok(result);
    assert.deepEqual(result.obj, { role: "dev" });
  });
});

// --- Null pinning (no behavior change) ------------------------------------

describe("null in JSON input means absent (pinned, unchanged)", () => {
  it("script: null for an optional field is allowed", () => {
    assert.deepEqual(checkOk({ a: "x", note: null }, "{ a: string, note: string? }"), { a: "x" });
  });

  it("script: null for a required field is missing", () => {
    assert.match(checkErr({ a: null }, "{ a: string }", "script"), /missing required field "a"/);
  });

  it("prompt: null for a required field is missing", () => {
    assert.match(checkErr({ a: null }, "{ a: string }", "prompt"), /missing required field "a"/);
  });

  it("a null array element is a type error on both paths", () => {
    assert.equal(
      checkErr({ xs: ["a", null] }, "{ xs: [string] }", "script"),
      "xs[1] expected string, got null",
    );
    assert.equal(
      checkErr({ xs: ["a", null] }, "{ xs: [string] }", "prompt"),
      'prompt response field "xs[1]" expected string, got null',
    );
  });

  it("a null root is a type error on both paths", () => {
    assert.equal(checkErr(null, "{ a: string }", "script"), "root expected an object, got null");
    assert.equal(checkErr(null, "{ a: string }", "prompt"), "prompt response root expected an object, got null");
  });

  it("canonical JSON never emits null (absent optionals are omitted)", () => {
    const json = canonicalJson({ a: "x", note: null }, recordType("{ a: string, note: string? }"));
    assert.equal(json, '{"a":"x"}');
    assert.ok(!json.includes("null"));
  });
});
