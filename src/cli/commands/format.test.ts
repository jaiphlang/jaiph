// `jaiph format` migrates the removed flat `use KEY …` clause to the `env { }`
// block; every other command rejects it. The shared fixture
// (test-fixtures/format-use) is also asserted by the VS Code format provider
// test and the Zed formatter (`jaiph lsp` textDocument/formatting) test.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(__dirname, "..", "..", "cli.js");
const FIXTURE = join(__dirname, "..", "..", "..", "..", "test-fixtures", "format-use");
const INPUT = readFileSync(join(FIXTURE, "input.jh"), "utf8");
const EXPECTED = readFileSync(join(FIXTURE, "expected.jh"), "utf8");

const dir = realpathSync(mkdtempSync(join(tmpdir(), "jaiph-format-use-")));
writeFileSync(join(dir, "gh.sh"), "#!/usr/bin/env bash\necho gh\n");

function jaiph(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
}

function copyInput(name: string): string {
  const file = join(dir, name);
  copyFileSync(join(FIXTURE, "input.jh"), file);
  return file;
}

test("jaiph format rewrites use KEY … to an env block, one key per line; returns types stay as printed", () => {
  const file = copyInput("fmt.jh");
  const r = jaiph(["format", file]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(file, "utf8"), EXPECTED);
  assert.ok(EXPECTED.includes("script release env {\n  GITHUB_TOKEN\n  NPM_TOKEN\n} = "));
});

test("jaiph format is idempotent on the env block and --check passes on it", () => {
  const file = join(dir, "again.jh");
  writeFileSync(file, EXPECTED);
  assert.equal(jaiph(["format", "--check", file]).status, 0);
  assert.equal(jaiph(["format", file]).status, 0);
  assert.equal(readFileSync(file, "utf8"), EXPECTED);
});

test("jaiph format --check fails on a file that still says use, and does not write it", () => {
  const file = copyInput("check.jh");
  const r = jaiph(["format", "--check", file]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /check\.jh: needs formatting/);
  assert.equal(readFileSync(file, "utf8"), INPUT);
});

test("jaiph compile of the same use text is E_PARSE at use", () => {
  const file = copyInput("compile.jh");
  const r = jaiph(["compile", file]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`${file}:2:31 E_PARSE host keys go in an env block: env \\{ KEY \\}`));
});

test("jaiph format still fails on use { KEY } and on env { KEY KEY }", () => {
  for (const src of ["script a use { KEY } = 'x'\n", "script a env { KEY KEY2 } = 'x'\n"]) {
    const file = join(dir, "bad.jh");
    writeFileSync(file, src);
    const r = jaiph(["format", file]);
    assert.equal(r.status, 1, src);
    assert.match(r.stderr, /^parse error: .* E_PARSE /, src);
    assert.equal(readFileSync(file, "utf8"), src);
  }
});
