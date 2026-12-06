import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import "./helpers";

function runJh(
  root: string,
  lines: string[],
  opts: { timeoutMs?: number } = {},
): { status: number | null; stdout: string; stderr: string; signal: NodeJS.Signals | null } {
  writeFileSync(join(root, "main.jh"), `${lines.join("\n")}\n`);
  const cliPath = join(process.cwd(), "dist/src/cli.js");
  const r = spawnSync("node", [cliPath, "run", join(root, "main.jh")], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env },
    timeout: opts.timeoutMs,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, signal: r.signal };
}

test("handle: catch on run async treats a recovered branch as a successful join", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-catch-"));
  try {
    const r = runJh(root, [
      "script always_fail = 'exit 1'",
      "def failing() {",
      "  always_fail()",
      "}",
      "export def main() {",
      "  async failing() catch (e) {",
      '    log "caught"',
      "  }",
      "}",
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /PASS/);
    assert.match(r.stdout, /caught/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handle: catch return on run async becomes the parent def return", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-catch-ret-"));
  try {
    const r = runJh(root, [
      "script always_fail = 'exit 1'",
      "def failing() {",
      "  always_fail()",
      "}",
      "export def main() {",
      "  async failing() catch (e) {",
      '    return "recovered"',
      "  }",
      "}",
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /recovered/, "catch return must surface as the parent return value");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handle: failed ${h} read empties the binding so a later catch sees empty", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-empty-"));
  try {
    const r = runJh(root, [
      "script always_fail = 'exit 1'",
      "def boom() {",
      "  always_fail()",
      "}",
      "def read_it(v) {",
      '  log "${v}"',
      "}",
      "export def main() {",
      "  const h = async boom()",
      "  read_it(h) catch (e) {",
      '    log "after:${h}:"',
      '    return "ok"',
      "  }",
      "}",
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /after::/, "failed resolve must empty h so ${h} is blank");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handle: for over an untyped async handle is rejected (arrays only)", () => {
  // `for` iterates typed arrays only; an untyped `Handle<string>` is a string,
  // not an array, so the old "iterate the token as one line" behaviour is gone.
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-for-"));
  try {
    const r = runJh(root, [
      "script three = '''",
      "printf 'a\\nb\\nc\\n'",
      "'''",
      "def producer() {",
      "  return three()",
      "}",
      "export def main() {",
      "  const h = async producer()",
      "  for line in h {",
      '    log "${line}"',
      "  }",
      "}",
    ]);
    assert.notEqual(r.status, 0, "for over an untyped handle must fail validation");
    assert.match(r.stderr, /for iterates arrays only/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handle: early return skips implicit join of unread async work", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-early-"));
  try {
    const r = runJh(
      root,
      [
        "script slow = 'sleep 30; echo done'",
        "def bg() {",
        "  slow()",
        "}",
        "export def main() {",
        "  async bg()",
        '  return "early"',
        "}",
      ],
      { timeoutMs: 8000 },
    );
    assert.equal(r.status, 0, `join must not wait for the 30s branch: ${r.stderr}`);
    assert.equal(r.signal, null, "spawn must not hit the 8s timeout");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handle: if-body async work joins before the step after the if", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-if-join-"));
  try {
    const r = runJh(root, [
      "script mark = 'sleep 1; echo done > .marker'",
      "script check_mark = 'test -f .marker && echo yes || echo no'",
      "def bg() {",
      "  mark()",
      "}",
      "export def main() {",
      '  const flag = "y"',
      "  if flag == \"y\" {",
      "    async bg()",
      "  }",
      "  const seen = check_mark()",
      "  return seen",
      "}",
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\byes\b/, "if-body join must finish before the next step");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handle: send from an async branch is delivered after the implicit join", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-async-send-"));
  try {
    const r = runJh(root, [
      "channel findings -> handler",
      "def handler(msg) {",
      '  log "got:${msg}"',
      "}",
      "def producer() {",
      '  send "hello" -> findings',
      "}",
      "export def main() {",
      "  async producer()",
      "}",
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /got:hello/, "inbox drain must run after the async join");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
