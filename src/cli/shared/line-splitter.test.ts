import { test } from "node:test";
import assert from "node:assert/strict";
import { createLineSplitter } from "./line-splitter";

test("createLineSplitter emits complete lines and strips a trailing CR", () => {
  const lines: string[] = [];
  const s = createLineSplitter((l) => lines.push(l));
  s.push("alpha\nbeta\r\n");
  s.push("gam");
  s.push("ma\n");
  assert.deepEqual(lines, ["alpha", "beta", "gamma"]);
  assert.equal(s.pending(), 0);
});

test("createLineSplitter flush emits the trailing partial line", () => {
  const lines: string[] = [];
  const s = createLineSplitter((l) => lines.push(l));
  s.push("no-newline-tail");
  assert.equal(s.pending(), "no-newline-tail".length);
  s.flush();
  assert.deepEqual(lines, ["no-newline-tail"]);
  assert.equal(s.pending(), 0);
});

test("a 10 MB line with no newline never grows the splitter buffer past the cap", () => {
  const cap = 1024;
  const lines: string[] = [];
  const s = createLineSplitter((l) => lines.push(l), cap);

  // Feed 10 MB of a single un-terminated line in 64 KiB chunks. Without the cap
  // the in-progress buffer would grow to the full 10 MB; with it, the buffer
  // must stay bounded and never exceed the cap after any push.
  const chunk = "x".repeat(64 * 1024);
  const totalBytes = 10 * 1024 * 1024;
  let pushed = 0;
  let maxPending = 0;
  while (pushed < totalBytes) {
    s.push(chunk);
    pushed += chunk.length;
    maxPending = Math.max(maxPending, s.pending());
    assert.ok(
      s.pending() <= cap,
      `buffer grew past the cap: ${s.pending()} > ${cap}`,
    );
  }
  assert.ok(maxPending <= cap, `max buffer ${maxPending} must be <= cap ${cap}`);
  // The capped prefix was surfaced as a line, and each emitted line is bounded.
  assert.ok(lines.length > 0, "the over-long line must surface its capped prefix");
  for (const l of lines) assert.ok(l.length <= cap, `emitted line ${l.length} > ${cap}`);

  // A newline closes the over-long line and drops its dropped tail; subsequent
  // normal lines flow again.
  lines.length = 0;
  s.push("\nafter\n");
  assert.deepEqual(lines, ["after"]);
  assert.equal(s.pending(), 0);
});
