// Validator behaviour for numeric comparisons in `if` / filter conditions: both
// sides must be `number`. A string subject with `<`, a string literal against a
// number subject, an optional subject without `??`, and a non-number operand ref
// are rejected; `==` with a number literal and valid ordering are accepted.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string): { code: string; message: string }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-numif-val-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = "type R = { score: number, title: string, maybe: number?, other: number }";

function def(body: string[]): string {
  return [TYPES, "export def main(r: R) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
}

test("a valid numeric comparison produces no diagnostics", () => {
  assert.deepEqual(diagnose(def(["if r.score < 7 {", '    log "x"', "  }"])), []);
});

test("a string subject with `<` is E_VALIDATE", () => {
  const errs = diagnose(def(["if r.title < 7 {", '    log "x"', "  }"]));
  assert.equal(errs.length, 1);
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, /"r\.title" is a string; < compares numbers/);
});

test("a string literal against a number subject is E_VALIDATE", () => {
  const errs = diagnose(def(['if r.score == "hi" {', '    log "x"', "  }"]));
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /"r\.score" is a number; compare it with a number, not a string/);
});

test("an optional subject without `??` is E_VALIDATE", () => {
  const errs = diagnose(def(["if r.maybe < 7 {", '    log "x"', "  }"]));
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /"r\.maybe" is optional; write r\.maybe \?\? <default>/);
});

test("`==` with a number literal on a number subject is accepted", () => {
  assert.deepEqual(diagnose(def(["if r.score == 0 {", '    log "x"', "  }"])), []);
});

test("a number field path on the right is accepted", () => {
  assert.deepEqual(diagnose(def(["if r.score < r.other {", '    log "x"', "  }"])), []);
});

test("a string field path on the right of `<` is E_VALIDATE", () => {
  const errs = diagnose(def(["if r.score < r.title {", '    log "x"', "  }"]));
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /"r\.title" is a string; < compares numbers/);
});
