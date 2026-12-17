import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

// No shadowing: within one file a name means one thing wherever it is visible.
// Every binding form is checked against every name visible at its declaration
// point (module top-level names and every enclosing binding); a collision is one
// `E_VALIDATE` at the new binding. Sibling scopes that never see each other may
// reuse a name.

/** Every diagnostic for `m.jh`, with the temp dir replaced by `<D>`. */
function diagnostics(lines: string[]): string[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-no-shadow-"));
  try {
    const entry = join(root, "m.jh");
    writeFileSync(entry, `${lines.join("\n")}\n`);
    return collectDiagnostics(loadModuleGraph(entry)).formatLines().map((l) => l.split(root).join("<D>"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const collision = (at: string, name: string, kind: string, line: number): string =>
  `<D>/m.jh:${at} E_VALIDATE name "${name}" is already bound as ${kind} at <D>/m.jh:${line}; pick another name`;

test("a branch const reusing a def parameter is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "export def main(name) {",
      '  if name == "a" {',
      '    const name = "b"',
      '    log "${name}"',
      "  }",
      "}",
    ]),
    [collision("3:5", "name", "parameter", 1)],
  );
});

test("a capture inside a match-valued branch reusing an enclosing const is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "script pick = 'echo x'",
      "export def main(status) {",
      '  const label = "outer"',
      "  const kind = match status {",
      '    "ok" => "fine"',
      '    _ => "bad"',
      "  }",
      '  if kind == "fine" {',
      "    const label = pick()",
      '    log "${label}"',
      "  }",
      "}",
    ]),
    [collision("9:5", "label", "const", 3)],
  );
});

test("a match-valued const in a loop body reusing an enclosing const is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "export def main(xs: [string]) {",
      '  const label = "outer"',
      "  for x in xs {",
      "    const label = match x {",
      '      "a" => "A"',
      '      _ => "other"',
      "    }",
      '    log "${label}"',
      "  }",
      "}",
    ]),
    [collision("4:5", "label", "const", 2)],
  );
});

test("a comprehension variable reusing a visible name is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "export def main() {",
      '  const x = "outer"',
      '  const xs = ["a", "b"]',
      "  const ys = [x for x in xs]",
      '  log "${ys}"',
      "}",
    ]),
    [collision("4:14", "x", "const", 2)],
  );
});

test("a fold variable reusing a visible name is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "export def main() {",
      '  const acc = "outer"',
      '  const xs = ["a", "b"]',
      '  const s = xs fold (acc: string = "", x) { return "${acc}${x}" }',
      '  log "${s}"',
      "}",
    ]),
    [collision("4:16", "acc", "const", 2)],
  );
});

test("a catch binding reusing a visible name is a collision; a nested recover reusing the catch binding too", () => {
  assert.deepEqual(
    diagnostics([
      "script boom = 'exit 1'",
      "export def main() {",
      '  const e = "outer"',
      "  boom() catch (e) {",
      '    log "${e}"',
      "  }",
      "  boom() catch (f) {",
      "    boom() recover (f) {",
      '      log "${f}"',
      "    }",
      "  }",
      "}",
    ]),
    [collision("4:3", "e", "const", 3), collision("8:5", "f", "catch binding", 7)],
  );
});

test("a def-local const, parameter, or prompt parameter reusing a module const is a collision", () => {
  assert.deepEqual(
    diagnostics([
      'const who = "module"',
      'prompt ask(who) = "hi ${who}"',
      "def greet(who) {",
      '  return "${who}"',
      "}",
      "export def main() {",
      '  const who = "def"',
      '  log "${who}"',
      "}",
    ]),
    [
      collision("2:1", "who", "const", 1),
      collision("3:1", "who", "const", 1),
      collision("7:3", "who", "const", 1),
    ],
  );
});

test("a nested def named like a module def is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "def helper() {",
      '  return "module"',
      "}",
      "export def main() {",
      "  def helper() {",
      '    return "nested"',
      "  }",
      '  log "${helper()}"',
      "}",
    ]),
    [collision("5:3", "helper", "def", 1)],
  );
});

test("a nested def / prompt parameter reusing an enclosing const is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "export def main() {",
      '  const who = "outer"',
      "  def inner(who) {",
      '    return "${who}"',
      "  }",
      '  prompt ask(who) = "hi ${who}"',
      '  const r = inner("x")',
      '  log "${r}"',
      "}",
    ]),
    [collision("3:3", "who", "const", 2), collision("6:3", "who", "const", 2)],
  );
});

test("a const inside a nested def reusing an enclosing binding is a collision", () => {
  assert.deepEqual(
    diagnostics([
      "export def main(who) {",
      "  def inner() {",
      '    const who = "inner"',
      '    return "${who}"',
      "  }",
      '  log "${inner()}"',
      "}",
    ]),
    [collision("3:5", "who", "parameter", 1)],
  );
});

test("a branch-local string const reusing a typed number const is a collision (no stale type)", () => {
  assert.deepEqual(
    diagnostics([
      "export def main() {",
      "  const n: number = 7",
      "  if n == 7 {",
      '    const n = "str"',
      "    const q: number = n",
      "    const r = { q: q }",
      '    log "${r}"',
      "  }",
      "}",
    ]),
    [collision("4:5", "n", "const", 2)],
  );
});

test("valid: sibling scopes that never see each other may reuse a name", () => {
  assert.deepEqual(
    diagnostics([
      "def first() {",
      '  const out = "a"',
      "  return out",
      "}",
      "export def main(flag) {",
      '  const out = "b"',
      '  if flag == "y" {',
      '    const msg = "yes"',
      '    log "${msg}"',
      "  } else {",
      '    const msg = "no"',
      '    log "${msg}"',
      "  }",
      '  const msg = "after"',
      "  def inner() {",
      '    const later = "inner"',
      "    return later",
      "  }",
      '  const later = "enclosing, declared after inner"',
      '  log "${out} ${msg} ${later} ${inner()} ${first()}"',
      "}",
    ]),
    [],
  );
});

test("valid: a nested def calls itself (its own name is not a collision)", () => {
  assert.deepEqual(
    diagnostics([
      "export def main() {",
      "  def count(n: number): number {",
      "    if n == 0 {",
      "      return 0",
      "    }",
      "    return count(0)",
      "  }",
      "  const c = count(2)",
      '  log "${c}"',
      "}",
    ]),
    [],
  );
});
