import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// Compile-time behaviour of typed channels (`channel findings: Finding -> …`,
// typed-records 9/11): a `send` payload is checked assignable to the channel's
// type, each route target's first parameter must accept it, and an untyped
// channel is unchanged (payload widens to canonical JSON).

const HEAD = ['type Finding = { path: string, severity: "low" | "high" }'];

function withTempDir(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-typed-channel-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function program(root: string, extra: string[]): string {
  writeFileSync(join(root, "m.jh"), [...HEAD, ...extra, ""].join("\n"));
  return join(root, "m.jh");
}

function expectError(extra: string[], re: RegExp): void {
  withTempDir((root) => {
    assert.throws(() => buildScripts(program(root, extra), join(root, "out")), re);
  });
}

function expectOk(extra: string[]): void {
  withTempDir((root) => {
    buildScripts(program(root, extra), join(root, "out"));
  });
}

// Item 1 + 2: a record literal assignable to the channel type is accepted.
test("a record literal payload assignable to the channel type is accepted", () => {
  expectOk([
    "channel findings: Finding -> analyst",
    "def analyst(f: Finding) {",
    '  log "${f.path}"',
    "}",
    "export def main() {",
    '  send { path: "a.ts", severity: "high" } -> findings',
    "}",
  ]);
});

// Item 2: a string payload into a record channel is E_VALIDATE with the hint.
test("a string payload into a typed channel is E_VALIDATE with the hint", () => {
  expectError(
    [
      "channel findings: Finding -> analyst",
      "def analyst(f: Finding) {",
      '  log "${f.path}"',
      "}",
      "export def main() {",
      '  send "oops" -> findings',
      "}",
    ],
    /channel "findings" carries Finding, got string; text becomes a record only through a prompt or script that declares returns Finding/,
  );
});

// Item 2: a wrong-shape record literal names the first differing field.
test("a wrong-shape record literal payload names the missing field", () => {
  expectError(
    [
      "channel findings: Finding -> analyst",
      "def analyst(f: Finding) {",
      '  log "${f.path}"',
      "}",
      "export def main() {",
      '  send { path: "a.ts" } -> findings',
      "}",
    ],
    /channel "findings" carries Finding, but the payload is not assignable: missing required field "severity"/,
  );
});

// Item 2: a record binding payload (`send ${r}`) keeps its type and is accepted.
test("a record binding payload is assignable to the channel type", () => {
  expectOk([
    "channel findings: Finding -> analyst",
    "def analyst(f: Finding) {",
    '  log "${f.path}"',
    "}",
    "export def main() {",
    "  const r: Finding = { path: \"a.ts\", severity: \"low\" }",
    "  send ${r} -> findings",
    "}",
  ]);
});

// Item 3: a route target whose first parameter is the same type is accepted.
test("a route target typed with the channel type is accepted", () => {
  expectOk([
    "channel findings: Finding -> analyst",
    "def analyst(f: Finding, chan, sender) {",
    '  log "${f.path}"',
    "}",
    "export def main() {",
    '  send { path: "a.ts", severity: "low" } -> findings',
    "}",
  ]);
});

// Item 3: an untyped first parameter receives canonical JSON and is accepted.
test("a route target with an untyped first parameter is accepted", () => {
  expectOk([
    "channel findings: Finding -> logger",
    "def logger(m) {",
    '  log "${m}"',
    "}",
    "export def main() {",
    '  send { path: "a.ts", severity: "low" } -> findings',
    "}",
  ]);
});

// Item 3: a typed first parameter of a different type is E_VALIDATE.
test("a route target first parameter of a different type is E_VALIDATE", () => {
  expectError(
    [
      "type Other = { x: string }",
      "channel findings: Finding -> analyst",
      "def analyst(f: Other) {",
      '  log "${f.x}"',
      "}",
      "export def main() {",
      '  send { path: "a.ts", severity: "low" } -> findings',
      "}",
    ],
    /route target "analyst" first parameter "f" is Other, but channel "findings" carries Finding/,
  );
});

// Untyped channels are unchanged: a string payload stays legal.
test("an untyped channel still accepts a string payload", () => {
  withTempDir((root) => {
    writeFileSync(
      join(root, "m.jh"),
      [
        "channel notes -> h",
        "def h(m) {",
        '  log "${m}"',
        "}",
        "export def main() {",
        '  send "hi" -> notes',
        "}",
        "",
      ].join("\n"),
    );
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});
