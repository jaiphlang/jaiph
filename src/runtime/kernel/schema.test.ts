import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { extractJson, checkValue, canonicalJson, describeSchema } from "./schema";
import { parseReturnsSchema, type TypeExpr } from "../../prompt-schema";

/** Parse a schema string to a record type (fails the test if it is malformed). */
function recordType(raw: string): TypeExpr {
  const parsed = parseReturnsSchema(raw);
  assert.ok(parsed.ok, `schema should parse: ${raw}`);
  return { kind: "record", fields: parsed.fields };
}

/** The error message of a failing check (fails the test if the check succeeds). */
function checkErr(obj: unknown, raw: string): string {
  const r = checkValue(obj, recordType(raw));
  assert.ok(!r.ok, `expected check to fail for ${raw}`);
  return r.message;
}

/** The canonical value of a passing check (fails the test if the check fails). */
function checkOk(obj: unknown, raw: string): unknown {
  const r = checkValue(obj, recordType(raw));
  assert.ok(r.ok, `expected check to pass: ${r.ok ? "" : r.message}`);
  return r.value;
}

describe("extractJson", () => {
  it("extracts from a plain JSON line", () => {
    const result = extractJson('{"role":"engineer"}');
    assert.ok(result);
    assert.deepEqual(result.obj, { role: "engineer" });
  });

  it("extracts balanced object from line with trailing text", () => {
    const result = extractJson('{"role":"optimizer"}garbage');
    assert.ok(result);
    assert.deepEqual(result.obj, { role: "optimizer" });
  });

  it("extracts from fenced code block", () => {
    const raw = "Some text\n```json\n{\"role\":\"dev\"}\n```\nMore text";
    const result = extractJson(raw);
    assert.ok(result);
    assert.deepEqual(result.obj, { role: "dev" });
  });

  it("prefers the answer over a small object in prose on the same line", () => {
    const raw = 'Checked the punct list `( ) { }` and it is fine. {"verdict":"accepted","tags":"dev-ready"}';
    const result = extractJson(raw);
    assert.ok(result);
    assert.deepEqual(result.obj, { verdict: "accepted", tags: "dev-ready" });
  });

  it("ignores braces inside JSON string values", () => {
    const raw = 'Done: {"body":"match … { and a stray } and ${x}","ok":"yes"}';
    const result = extractJson(raw);
    assert.ok(result);
    assert.deepEqual(result.obj, { body: "match … { and a stray } and ${x}", ok: "yes" });
  });

  it("extracts embedded JSON from a line", () => {
    const raw = "Result: {\"name\":\"test\"} here";
    const result = extractJson(raw);
    assert.ok(result);
    assert.deepEqual(result.obj, { name: "test" });
  });

  it("reports a diagnostic (obj null) for non-JSON text, writing nothing to stderr", () => {
    const chunks: string[] = [];
    const origWrite = process.stderr.write;
    process.stderr.write = ((c: string | Uint8Array) => {
      chunks.push(typeof c === "string" ? c : Buffer.from(c).toString("utf8"));
      return true;
    }) as typeof process.stderr.write;
    const result = extractJson("not json at all");
    process.stderr.write = origWrite;
    assert.equal(result.obj, null);
    assert.ok("diagnostic" in result && result.diagnostic.includes("prompt returned invalid JSON"));
    assert.equal(chunks.join(""), "", "extractJson must not write to stderr");
  });
});

describe("checkValue — scalars (unchanged messages)", () => {
  it("returns the value when all fields present and correct", () => {
    assert.deepEqual(checkOk({ name: "test", count: 42 }, "{ name: string, count: number }"), { name: "test", count: 42 });
  });

  it("names a missing required field", () => {
    assert.match(checkErr({}, "{ role: string }"), /missing required field "role"/);
  });

  it("names field, expected type, and actual type on mismatch", () => {
    assert.equal(
      checkErr({ role: 42 }, "{ role: string }"),
      'prompt response field "role" expected string, got number',
    );
  });
});

describe("checkValue — enums (unchanged messages)", () => {
  const schema = '{ status: "approve" | "reject" | "unsure" }';

  it("accepts each listed literal", () => {
    for (const v of ["approve", "reject", "unsure"]) {
      assert.deepEqual(checkOk({ status: v }, schema), { status: v });
    }
  });

  it("rejects an unlisted value naming field, value, and literals", () => {
    assert.equal(
      checkErr({ status: "aprove" }, schema),
      'prompt response field "status" must be one of "approve" | "reject" | "unsure", got "aprove"',
    );
  });

  it("rejects a non-string value", () => {
    assert.equal(
      checkErr({ status: 1 }, schema),
      'prompt response field "status" expected one of "approve" | "reject" | "unsure", got number',
    );
  });
});

describe("checkValue — one-level arrays (unchanged messages)", () => {
  const schema = "{ key_changes: [{ path: string, start: number, end: number, note: string }] }";

  it("accepts a matching array", () => {
    const obj = { key_changes: [{ path: "a.ts", start: 1, end: 9, note: "x" }] };
    assert.deepEqual(checkOk(obj, schema), obj);
  });

  it("accepts an empty array", () => {
    assert.deepEqual(checkOk({ key_changes: [] }, schema), { key_changes: [] });
  });

  it("rejects a non-array", () => {
    assert.equal(
      checkErr({ key_changes: "oops" }, schema),
      'prompt response field "key_changes" expected an array, got string',
    );
  });

  it("rejects a record missing a declared field, naming the path", () => {
    const obj = {
      key_changes: [
        { path: "a.ts", start: 1, end: 9, note: "x" },
        { path: "b.ts", start: 2, end: 9, note: "y" },
        { path: "c.ts", end: 9, note: "z" },
      ],
    };
    assert.equal(
      checkErr(obj, schema),
      'prompt response is missing required field "key_changes[2].start"',
    );
  });

  it("rejects a field of the wrong type, naming the path", () => {
    const obj = { key_changes: [{ path: "a.ts", start: 1, end: 9, note: "x" }, { path: "b.ts", start: "nope", end: 9, note: "y" }] };
    assert.equal(
      checkErr(obj, schema),
      'prompt response field "key_changes[1].start" expected number, got string',
    );
  });

  it("validates an enum inside an array record", () => {
    assert.equal(
      checkErr({ rows: [{ verdict: "maybe" }] }, '{ rows: [{ verdict: "ok" | "bad" }] }'),
      'prompt response field "rows[0].verdict" must be one of "ok" | "bad", got "maybe"',
    );
  });
});

describe("checkValue — nesting, optionals, unknowns, canonical order", () => {
  it("names a depth-3 path in an error message", () => {
    const schema = "{ changes: [{ owner: { name: string } }] }";
    const obj = {
      changes: [
        { owner: { name: "a" } },
        { owner: { name: "b" } },
        { owner: { name: 7 } },
      ],
    };
    assert.equal(
      checkErr(obj, schema),
      'prompt response field "changes[2].owner.name" expected string, got number',
    );
  });

  it("treats an optional field as absent when the key is missing", () => {
    assert.deepEqual(checkOk({ a: "x" }, "{ a: string, note: string? }"), { a: "x" });
  });

  it("treats an optional field as absent when the value is null", () => {
    assert.deepEqual(checkOk({ a: "x", note: null }, "{ a: string, note: string? }"), { a: "x" });
  });

  it("rejects a required field that is absent", () => {
    assert.match(checkErr({}, "{ a: string }"), /missing required field "a"/);
  });

  it("rejects a required field that is null", () => {
    assert.match(checkErr({ a: null }, "{ a: string }"), /missing required field "a"/);
  });

  it("drops unknown keys from the returned value", () => {
    const value = checkOk({ a: "x", extra: 1, nested: { keep: 2 } }, "{ a: string }");
    assert.deepEqual(value, { a: "x" });
  });

  it("drops unknown keys inside nested records", () => {
    const value = checkOk({ meta: { owner: "ann", extra: "drop" } }, "{ meta: { owner: string } }");
    assert.deepEqual(value, { meta: { owner: "ann" } });
  });

  it("returns keys in declared order regardless of input order", () => {
    const value = checkOk({ c: 3, a: 1, b: 2 }, "{ a: number, b: number, c: number }");
    assert.deepEqual(Object.keys(value as object), ["a", "b", "c"]);
  });
});

describe("canonicalJson", () => {
  it("emits compact JSON in declared order for a fixed input", () => {
    const schema = "{ meta: { owner: string, tags: [string] }, count: number, note: string? }";
    // Keys out of order, an absent optional, and an unknown key.
    const obj = { count: 2, meta: { tags: ["x", "y"], owner: "ann", junk: true }, surprise: 9 };
    assert.equal(
      canonicalJson(obj, recordType(schema)),
      '{"meta":{"owner":"ann","tags":["x","y"]},"count":2}',
    );
  });
});

describe("describeSchema", () => {
  it("describes scalars, enums, and arrays of records in plain words", () => {
    const schema = '{ name: string, status: "approve" | "reject", rows: [{ path: string, kind: "add" | "del" }] }';
    const parsed = parseReturnsSchema(schema);
    assert.ok(parsed.ok);
    const text = describeSchema(parsed.fields);
    assert.match(text, /Respond with exactly one line of valid JSON/);
    assert.match(text, /- name: string/);
    assert.match(text, /- status: one of "approve", "reject"/);
    assert.match(text, /- rows: an array of objects, each with \{ path: string, kind: one of "add", "del" \}/);
  });

  it("describes nested records, arrays of scalars, and optional fields", () => {
    const schema = "{ meta: { owner: string, tags: [string] }, note: string? }";
    const parsed = parseReturnsSchema(schema);
    assert.ok(parsed.ok);
    const text = describeSchema(parsed.fields);
    assert.match(text, /- meta: an object with \{ owner: string, tags: an array of string \}/);
    assert.match(text, /- note \(optional\): string/);
  });
});
