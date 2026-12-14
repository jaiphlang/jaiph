import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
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

/** Run init with stderr captured, so refusal tests stay quiet and can assert the message. */
function runInitCapturingStderr(args: string[]): { code: number; err: string } {
  let err = "";
  const origErr = process.stderr.write;
  const origOut = process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    return { code: runInit(args), err };
  } finally {
    process.stderr.write = origErr;
    process.stdout.write = origOut;
  }
}

function pathExistsNoFollow(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

test("init: refuses .jaiph/SKILL.md symlinked to a file outside the workspace", () => {
  const root = makeTempDir();
  try {
    const ws = join(root, "ws");
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "outside original\n", "utf8");
    mkdirSync(join(ws, ".jaiph"), { recursive: true });
    symlinkSync(outside, join(ws, ".jaiph", "SKILL.md"));
    const { code, err } = runInitCapturingStderr([ws]);
    assert.equal(code, 1);
    assert.equal(readFileSync(outside, "utf8"), "outside original\n");
    assert.match(err, /SKILL\.md is not a regular file/);
    // Nothing else is written once a target is refused.
    assert.equal(existsSync(join(ws, ".jaiph", ".gitignore")), false);
    assert.equal(existsSync(join(ws, ".jaiph", "bootstrap.jh")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const name of [".gitignore", "bootstrap.jh"]) {
  test(`init: refuses a dangling .jaiph/${name} symlink pointing outside`, () => {
    const root = makeTempDir();
    try {
      const ws = join(root, "ws");
      const target = join(root, `planted-${name}`);
      mkdirSync(join(ws, ".jaiph"), { recursive: true });
      if (name === "bootstrap.jh") {
        // A matching .gitignore gets init past its first target.
        writeFileSync(join(ws, ".jaiph", ".gitignore"), CANONICAL_GITIGNORE, "utf8");
      }
      symlinkSync(target, join(ws, ".jaiph", name));
      const { code, err } = runInitCapturingStderr([ws]);
      assert.equal(code, 1);
      assert.equal(pathExistsNoFollow(target), false);
      assert.match(err, /is not a regular file/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("init: refuses .jaiph symlinked to an outside directory", () => {
  const root = makeTempDir();
  try {
    const ws = join(root, "ws");
    const outsideDir = join(root, "outside-dir");
    mkdirSync(ws);
    mkdirSync(outsideDir);
    symlinkSync(outsideDir, join(ws, ".jaiph"));
    const { code, err } = runInitCapturingStderr([ws]);
    assert.equal(code, 1);
    assert.match(err, /\.jaiph is not a real directory/);
    assert.deepEqual(readdirSync(outsideDir), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init: refuses a dangling .jaiph symlink", () => {
  const root = makeTempDir();
  try {
    const ws = join(root, "ws");
    const target = join(root, "planted-jaiph-dir");
    mkdirSync(ws);
    symlinkSync(target, join(ws, ".jaiph"));
    const { code, err } = runInitCapturingStderr([ws]);
    assert.equal(code, 1);
    assert.match(err, /\.jaiph is not a real directory/);
    assert.equal(pathExistsNoFollow(target), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init: re-run makes an existing template bootstrap.jh executable", () => {
  const dir = makeTempDir();
  try {
    assert.equal(runInitCapturingStderr([dir]).code, 0);
    const bootstrap = join(dir, ".jaiph", "bootstrap.jh");
    assert.equal(statSync(bootstrap).mode & 0o777, 0o755);
    chmodSync(bootstrap, 0o644);
    assert.equal(runInitCapturingStderr([dir]).code, 0);
    assert.equal(statSync(bootstrap).mode & 0o777, 0o755);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Simulates a released npm install, which ships only dist/src/: with no
// install-tree jaiph-skill.md, the checkout's docs/jaiph-skill.md must not win.
test("init: SKILL.md never comes from docs/jaiph-skill.md in the current directory", () => {
  const root = makeTempDir();
  try {
    const repoRoot = resolve(__dirname, "..", "..", "..", "..");
    const pkg = join(root, "pkg");
    cpSync(join(repoRoot, "dist", "src"), join(pkg, "dist", "src"), {
      recursive: true,
      filter: (src) => !src.endsWith(".test.js") && !src.endsWith(".map"),
    });
    symlinkSync(join(repoRoot, "node_modules"), join(pkg, "node_modules"));
    const ws = join(root, "ws");
    mkdirSync(join(ws, "docs"), { recursive: true });
    const marker = "CWD-SKILL-MARKER-7f3a";
    writeFileSync(join(ws, "docs", "jaiph-skill.md"), `${marker}\n`, "utf8");
    const env = { ...process.env };
    delete env.JAIPH_SKILL_PATH;
    const result = spawnSync(process.execPath, [join(pkg, "dist", "src", "cli.js"), "init"], {
      cwd: ws,
      env,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const skill = readFileSync(join(ws, ".jaiph", "SKILL.md"), "utf8");
    assert.equal(skill.includes(marker), false);
    assert.ok(skill.length > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
