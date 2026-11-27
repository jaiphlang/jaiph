import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DIAGNOSTIC_CODES, JaiphError, jaiphError } from "./errors";
import { diagnosticFromThrown } from "./diagnostics";

// Compiled test lives at dist/src/, so repo root is two levels up.
const repoRoot = resolve(__dirname, "../..");
const srcRoot = join(repoRoot, "src");

// Standalone `E_*` code literals: a quote, the code, a closing quote. This
// matches a bare code string (e.g. "E_PARSE") but not a code embedded mid-text
// (e.g. `E_INBOX_DISPATCH_LIMIT: drained ...` inside a message template), which
// is a message, not a diagnostic code.
const CODE_LITERAL = /["'`](E_[A-Z0-9_]+)["'`]/g;

function tsSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...tsSources(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("JaiphError / DiagnosticCode", () => {
  it("every E_* code literal under src/ (outside tests) is a DiagnosticCode", () => {
    const known = new Set<string>(DIAGNOSTIC_CODES);
    const unregistered = new Map<string, string>(); // code -> first file seen in
    for (const file of tsSources(srcRoot)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(CODE_LITERAL)) {
        const code = m[1];
        if (!known.has(code) && !unregistered.has(code)) {
          unregistered.set(code, file.slice(repoRoot.length + 1));
        }
      }
    }
    assert.deepEqual(
      [...unregistered.entries()],
      [],
      "E_* literals missing from DIAGNOSTIC_CODES — add them to src/errors.ts",
    );
  });

  it("recovers fields without mis-splitting a path shaped like a diagnostic", () => {
    // The file path itself contains `:3:4 E_FAKE `, the exact shape the old
    // regex keyed on. Typed fields recover the real location/code regardless.
    const file = "weird:3:4 E_FAKE path.jh";
    const err = jaiphError(file, 10, 5, "E_PARSE", "boom :1:2 E_ALSO_FAKE text");
    const d = diagnosticFromThrown(err);
    assert.ok(d);
    assert.equal(d.file, file);
    assert.equal(d.line, 10);
    assert.equal(d.col, 5);
    assert.equal(d.code, "E_PARSE");
    assert.equal(d.message, "boom :1:2 E_ALSO_FAKE text");
  });

  it("message stays byte-identical to the formatted string", () => {
    const err = jaiphError("input.jh", 2, 3, "E_VALIDATE", "nope");
    assert.ok(err instanceof JaiphError);
    assert.ok(err instanceof Error);
    assert.equal(err.message, "input.jh:2:3 E_VALIDATE nope");
  });

  it("a non-JaiphError throw returns null (fallback)", () => {
    assert.equal(diagnosticFromThrown(new Error("input.jh:1:2 E_PARSE boom")), null);
    assert.equal(diagnosticFromThrown("not an error"), null);
  });
});
