import test from "node:test";
import assert from "node:assert/strict";
import { extractJson } from "./schema-extract.js";

/** Capture process.stderr.write for the duration of `fn`. */
function captureStderr(fn: () => void): string {
  const chunks: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown as (c: string | Uint8Array) => boolean) = ((c: string | Uint8Array) => {
    chunks.push(typeof c === "string" ? c : Buffer.from(c).toString("utf8"));
    return true;
  }) as unknown as typeof process.stderr.write;
  try {
    fn();
  } finally {
    (process.stderr.write as unknown as typeof process.stderr.write) = original as typeof process.stderr.write;
  }
  return chunks.join("");
}

function hasDangerByte(s: string): boolean {
  return /[\x1b\x80-\x9f]/.test(s);
}

test("extractJson: the `Last line` parse-error sink strips terminal control sequences", () => {
  // A non-parseable last line carrying OSC 52 (clipboard) and a cursor-up CSI.
  const raw = `noise\n\x1b]52;c;QUJDRA==\x07\x1b[3A{not json`;
  let out = "";
  const stderr = captureStderr(() => {
    out = String(extractJson(raw));
  });
  assert.equal(out, "null", "invalid JSON returns null");
  assert.ok(stderr.includes("Last line:"), "the Last line diagnostic is printed");
  assert.ok(!hasDangerByte(stderr), "no ESC or C1 byte reaches the operator's stderr");
});
