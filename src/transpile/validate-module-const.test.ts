// Validator behaviour for module-level record / array literal consts
// (`const roster: [Tier] = [ … ]`): the annotation is checked for assignability,
// an unannotated literal gets its inferred type, and the const is a typed record
// binding in every def of the module (field access, `for`, typed call arguments,
// parameter and `??` defaults). Module consts stay non-importable.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string, files: Record<string, string> = {}): { code: string; message: string; line: number; col: number }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-modconst-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message, line: e.line, col: e.col }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = [
  'type Agent = { backend: "claude" | "cursor", model: string }',
  'type Tier = { name: "deep" | "quick", agents: [Agent] }',
];

const ROSTER = [
  "const roster: [Tier] = [",
  '  { name: "deep", agents: [{ backend: "claude", model: "opus" }] },',
  '  { name: "quick", agents: [{ backend: "claude", model: "sonnet" }] },',
  "]",
];

test("module const: the annotated roster is a typed array in every def", () => {
  const errors = diagnose([
    ...TYPES,
    ...ROSTER,
    "def pick(tiers: [Tier] = roster): string {",
    '  return tiers[0].agents[0].model ?? "none"',
    "}",
    "def count(tiers: [Tier]): number {",
    "  return tiers.length",
    "}",
    "def first(tiers: [Tier]?): string {",
    "  const ts = tiers ?? roster",
    '  return ts[0].name ?? "deep"',
    "}",
    "export def main() {",
    '  log "${roster.length} ${roster} ${[t.name for t in roster].join(",")}"',
    "  for t in roster {",
    '    log "${t.agents[0].backend ?? "claude"}"',
    "  }",
    "  const n = count(roster)",
    "  const m = pick()",
    "  const f = first()",
    '  if roster[0].name ?? "deep" == "quick" {',
    '    log "quick"',
    "  }",
    "}",
  ].join("\n"));
  assert.deepEqual(errors, []);
});

test("module const: a mismatching annotation is E_VALIDATE naming the differing field", () => {
  const errors = diagnose([
    ...TYPES,
    "const roster: [Tier] = [",
    '  { name: "deep", agents: [{ backend: "codex", model: "o3" }] },',
    "]",
    "export def main() {",
    '  log "${roster}"',
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.code, "E_VALIDATE");
  assert.equal(errors[0]!.line, 3);
  assert.match(errors[0]!.message, /^"roster" is not assignable to \[Tier\]: .*backend/);
});

test("module const: an unannotated literal has its inferred type", () => {
  const ok = diagnose([
    'const cfg = { owner: "me", limits: [1, 2] }',
    "export def main() {",
    '  log "${cfg.owner} ${cfg.limits.length}"',
    "}",
  ].join("\n"));
  assert.deepEqual(ok, []);
  const bad = diagnose([
    'const cfg = { owner: "me" }',
    "export def main() {",
    '  log "${cfg.missing}"',
    "}",
  ].join("\n"));
  assert.equal(bad.length, 1);
  assert.equal(bad[0]!.code, "E_VALIDATE");
  assert.match(bad[0]!.message, /missing/);
});

test("module const: a literal argument to a typed parameter is checked like any record", () => {
  const errors = diagnose([
    "type Cfg = { owner: string, retries: number }",
    'const cfg = { owner: "me" }',
    "def show(c: Cfg) {",
    '  log "${c.owner}"',
    "}",
    "export def main() {",
    "  show(cfg)",
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.code, "E_VALIDATE");
  assert.match(errors[0]!.message, /retries/);
});

test("module const: a parameter default of the wrong type is E_VALIDATE", () => {
  const errors = diagnose([
    "const nums = [1, 2]",
    "def f(xs: [string] = nums) {",
    '  log "${xs}"',
    "}",
    "export def main() {",
    "  f()",
    "}",
  ].join("\n"));
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.code, "E_VALIDATE");
  assert.match(errors[0]!.message, /default/);
});

test("module const: references resolve only to earlier module consts; `[]` needs an annotation", () => {
  const errors = diagnose([
    'const owner = "me"',
    "const a = { owner: owner, tag: later }",
    'const b = { note: "${owner}-${nope}" }',
    "const later = [1]",
    "const empty = []",
    'const typedEmpty: [string] = []',
    "export def main() {",
    '  log "${a} ${b} ${typedEmpty}"',
    "}",
  ].join("\n"));
  assert.deepEqual(
    errors.map((e) => [e.line, e.message.split(";")[0]]),
    [
      [2, 'unknown identifier "later" in module const'],
      [3, 'unknown identifier "nope" in module const'],
      [5, "annotate it: const empty: [string] = []"],
    ],
  );
});

test("module const: a typed module const is not importable, like any module const", () => {
  const errors = diagnose(
    [
      'import "./lib.jh" as lib',
      "export def main() {",
      '  log "${lib.roster}"',
      "}",
    ].join("\n"),
    { "lib.jh": 'const roster = ["a"]\nexport def f() {\n  log "${roster}"\n}\n' },
  );
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.code, "E_VALIDATE");
});
