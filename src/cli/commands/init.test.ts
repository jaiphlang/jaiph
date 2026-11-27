import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInit } from "./init";
import { parsejaiph } from "../../parser";

const CANONICAL_GITIGNORE = "runs\ntmp\n";

function makeTempDir(): string {
  const dir = join(tmpdir(), `jaiph-init-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

test("init: creates .jaiph/.gitignore with runs and tmp", () => {
  const dir = makeTempDir();
  try {
    assert.equal(runInit([dir]), 0);
    const gi = join(dir, ".jaiph", ".gitignore");
    assert.equal(existsSync(gi), true);
    assert.equal(readFileSync(gi, "utf8"), CANONICAL_GITIGNORE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init: second run succeeds when .gitignore matches template", () => {
  const dir = makeTempDir();
  try {
    assert.equal(runInit([dir]), 0);
    assert.equal(runInit([dir]), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init: generated bootstrap uses triple-quoted prompt and parses", () => {
  const dir = makeTempDir();
  try {
    assert.equal(runInit([dir]), 0);
    const bootstrapPath = join(dir, ".jaiph", "bootstrap.jh");
    const source = readFileSync(bootstrapPath, "utf8");
    assert.equal(source.includes('prompt """'), true);
    assert.doesNotThrow(() => parsejaiph(source, bootstrapPath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init: fails when .jaiph/.gitignore exists with unexpected content", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(join(dir, ".jaiph", ".gitignore"), "custom\n", "utf8");
    assert.equal(runInit([dir]), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init: fails when .jaiph/bootstrap.jh exists with unexpected content", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(join(dir, ".jaiph", ".gitignore"), CANONICAL_GITIGNORE, "utf8");
    writeFileSync(join(dir, ".jaiph", "bootstrap.jh"), "# not the template\n", "utf8");
    assert.equal(runInit([dir]), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init: rejects an existing non-directory path with a clean message", () => {
  const dir = makeTempDir();
  try {
    const filePath = join(dir, "not-a-dir.txt");
    writeFileSync(filePath, "x", "utf8");
    // Existing non-directory hits the guard at init.ts:53-55 (rc 1, no throw).
    assert.equal(runInit([filePath]), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A nonexistent path is caught by init.ts's statSync try/catch (rc 1, no throw):
// it prints the one-line "cannot read" message instead of a raw ENOENT stack.
test("init: rejects a nonexistent path with a clean message", () => {
  const dir = makeTempDir();
  const missing = join(dir, "does-not-exist-xyz");
  let err = "";
  const origErr = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    assert.equal(runInit([missing]), 1);
  } finally {
    process.stderr.write = origErr;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(err, `jaiph init: cannot read ${missing}\n`);
  // No stack frame or raw errno text leaks through.
  assert.doesNotMatch(err, /ENOENT|at |Error:/);
});
