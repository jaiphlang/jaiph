import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OutputHandles,
  forceValue,
  handleStdinSource,
  readFilePreview,
  formatInvalidAsyncHandleError,
  BARE_HANDLE_RE,
} from "./output-handles";
import type { StepResult } from "./runtime-mock";

// ---------------------------------------------------------------------------
// OutputHandles: create / createResolved / is / resolve / refOf
// ---------------------------------------------------------------------------

test("OutputHandles.create: registers a pending handle and resolve awaits it", async () => {
  const h = new OutputHandles();
  const id = h.create("ref()", Promise.resolve({ status: 0, output: "hi", error: "" }));
  assert.ok(h.is(id), "created id is live");
  assert.equal(h.refOf(id), "ref()");
  assert.deepEqual(await h.resolve(id), { status: 0, output: "hi", error: "" });
});

test("OutputHandles.create: each handle gets a distinct id", () => {
  const h = new OutputHandles();
  const a = h.create("a()", Promise.resolve({ status: 0, output: "", error: "" }));
  const b = h.create("b()", Promise.resolve({ status: 0, output: "", error: "" }));
  assert.notEqual(a, b);
});

test("OutputHandles.createResolved: is() true and resolve returns the eager result", async () => {
  const h = new OutputHandles();
  const result: StepResult = { status: 0, output: "", error: "", valueFile: "/tmp/x" };
  const id = h.createResolved("failure", result);
  assert.ok(h.is(id));
  assert.equal(h.refOf(id), "failure");
  assert.strictEqual(await h.resolve(id), result);
});

test("OutputHandles.resolve: caches the promised result (awaited once)", async () => {
  const h = new OutputHandles();
  let awaits = 0;
  const id = h.create(
    "once()",
    (async () => {
      awaits += 1;
      return { status: 0, output: "v", error: "" };
    })(),
  );
  await h.resolve(id);
  await h.resolve(id);
  assert.equal(awaits, 1, "the underlying promise body runs exactly once");
});

test("OutputHandles.is / resolve: an unknown id is not live and yields the invalid-handle error", async () => {
  const h = new OutputHandles();
  assert.equal(h.is("__JAIPH_HANDLE__99"), false);
  assert.equal(h.refOf("__JAIPH_HANDLE__99"), undefined);
  const r = await h.resolve("__JAIPH_HANDLE__99");
  assert.equal(r.status, 1);
  assert.equal(r.error, formatInvalidAsyncHandleError("__JAIPH_HANDLE__99"));
});

// ---------------------------------------------------------------------------
// forceValue: eager returnValue wins, then on-disk valueFile, then output
// ---------------------------------------------------------------------------

test("forceValue: an eager returnValue wins over everything", () => {
  assert.equal(forceValue({ status: 0, output: "out", error: "", returnValue: "eager" }), "eager");
});

test("forceValue: an empty-string returnValue is kept (not treated as unset)", () => {
  assert.equal(forceValue({ status: 0, output: "out", error: "", returnValue: "" }), "");
});

test("forceValue: a valueFile is read and trimmed", () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-oh-force-"));
  try {
    const f = join(dir, "v");
    writeFileSync(f, "  bytes\n");
    assert.equal(forceValue({ status: 0, output: "", error: "", valueFile: f }), "bytes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forceValue: a missing valueFile yields an empty string", () => {
  assert.equal(forceValue({ status: 0, output: "", error: "", valueFile: "/no/such/file" }), "");
});

test("forceValue: falls back to the trimmed in-memory output", () => {
  assert.equal(forceValue({ status: 0, output: "  hello \n", error: "" }), "hello");
});

// ---------------------------------------------------------------------------
// handleStdinSource: bytes for returnValue, file for valueFile, trimmed output
// ---------------------------------------------------------------------------

test("handleStdinSource: an eager returnValue becomes a bytes source", () => {
  assert.deepEqual(handleStdinSource({ status: 0, output: "", error: "", returnValue: "x" }), {
    kind: "bytes",
    bytes: "x",
  });
});

test("handleStdinSource: a valueFile becomes a file source (streamed, not slurped)", () => {
  assert.deepEqual(handleStdinSource({ status: 0, output: "", error: "", valueFile: "/p" }), {
    kind: "file",
    path: "/p",
  });
});

test("handleStdinSource: falls back to the trimmed in-memory output as bytes", () => {
  assert.deepEqual(handleStdinSource({ status: 0, output: " o \n", error: "" }), {
    kind: "bytes",
    bytes: "o",
  });
});

// ---------------------------------------------------------------------------
// readFilePreview: bounded read, missing file -> ""
// ---------------------------------------------------------------------------

test("readFilePreview: returns at most `limit` bytes of the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-oh-prev-"));
  try {
    const f = join(dir, "big");
    writeFileSync(f, "abcdefghij");
    assert.equal(readFilePreview(f, 4), "abcd");
    assert.equal(readFilePreview(f, 100), "abcdefghij");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readFilePreview: a missing file yields an empty string", () => {
  assert.equal(readFilePreview("/no/such/file", 10), "");
});

// ---------------------------------------------------------------------------
// mergeFailure: stdout then stderr concatenated into one `.merged` capture
// ---------------------------------------------------------------------------

test("mergeFailure: concatenates stdout then stderr into a .merged file under runDir", () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-oh-merge-"));
  try {
    const out = join(dir, "out");
    const err = join(dir, "err");
    writeFileSync(out, "STDOUT");
    writeFileSync(err, "STDERR");
    const h = new OutputHandles();
    const merged = h.mergeFailure(dir, out, err);
    assert.match(merged, /000001-recover\.merged$/, "first merge gets the 000001 sequence under runDir");
    assert.equal(readFileSync(merged, "utf8"), "STDOUTSTDERR");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mergeFailure: increments the sequence per call and tolerates missing inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-oh-merge2-"));
  try {
    const err = join(dir, "err");
    writeFileSync(err, "only-stderr");
    const h = new OutputHandles();
    h.mergeFailure(dir, undefined, undefined); // 000001 (empty)
    const merged = h.mergeFailure(dir, "/no/such/out", err); // 000002, missing stdout skipped
    assert.match(merged, /000002-recover\.merged$/);
    assert.equal(readFileSync(merged, "utf8"), "only-stderr");
    assert.ok(existsSync(join(dir, "000001-recover.merged")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// BARE_HANDLE_RE: the one pattern for a bare `"${ident}"` operand
// ---------------------------------------------------------------------------

test("BARE_HANDLE_RE: matches a bare quoted interpolation and captures the name", () => {
  const m = '"${failure}"'.match(BARE_HANDLE_RE);
  assert.ok(m);
  assert.equal(m![1], "failure");
});

test("BARE_HANDLE_RE: rejects anything decorated around the reference", () => {
  assert.equal('"prefix ${x}"'.match(BARE_HANDLE_RE), null);
  assert.equal('"${x} suffix"'.match(BARE_HANDLE_RE), null);
  assert.equal('${x}'.match(BARE_HANDLE_RE), null);
  assert.equal('"${x.field}"'.match(BARE_HANDLE_RE), null);
});
