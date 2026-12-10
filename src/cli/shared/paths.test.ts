import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { detectWorkspaceRoot, isWindowsDriveRoot, type WorkspaceOwnershipSeam } from "./paths";

const POSIX = process.platform !== "win32";

/** A seam reporting a fixed euid and a per-path owner lookup. */
function seam(euid: number, ownerUid: (path: string) => number | undefined): WorkspaceOwnershipSeam {
  return { euid: () => euid, ownerUid };
}

/**
 * Build `<base>/ancestor/.jaiph` + `<base>/ancestor/project` under `/tmp`
 * (not `os.tmpdir()`), so the macOS `var/folders` and shared-tmp guards never
 * pre-empt the ownership check we are exercising. Returns the created paths.
 */
function makeAncestorScenario(): { base: string; ancestor: string; project: string } {
  const base = mkdtempSync(join("/tmp", "jaiph-owner-"));
  const ancestor = join(base, "ancestor");
  const project = join(ancestor, "project");
  mkdirSync(join(ancestor, ".jaiph"), { recursive: true });
  mkdirSync(project, { recursive: true });
  return { base, ancestor, project };
}

/** Capture `process.stderr.write` output during `body`; restores the writer after. */
function captureStderr(body: () => void): string {
  const chunks: string[] = [];
  const orig = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    body();
  } finally {
    process.stderr.write = orig;
  }
  return chunks.join("");
}

test("detectWorkspaceRoot: ancestor .jaiph owned by another non-root uid is skipped", { skip: !POSIX }, () => {
  const { base, ancestor, project } = makeAncestorScenario();
  try {
    // ancestor and its marker belong to uid 1234; everything else belongs to us.
    const foreign = seam(1000, (p) => (p.startsWith(ancestor) ? 1234 : 1000));
    // The planted ancestor is skipped; with no other marker up the tree the
    // start directory wins.
    assert.equal(detectWorkspaceRoot(project, foreign), resolve(project));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("detectWorkspaceRoot: ancestor owned by the current uid is accepted", { skip: !POSIX }, () => {
  const { base, ancestor, project } = makeAncestorScenario();
  try {
    const mine = seam(1000, () => 1000);
    assert.equal(detectWorkspaceRoot(project, mine), resolve(ancestor));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("detectWorkspaceRoot: ancestor owned by root is accepted", { skip: !POSIX }, () => {
  const { base, ancestor, project } = makeAncestorScenario();
  try {
    const rootOwned = seam(1000, () => 0);
    assert.equal(detectWorkspaceRoot(project, rootOwned), resolve(ancestor));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("detectWorkspaceRoot: one notice names the skipped ancestor", { skip: !POSIX }, () => {
  const { base, ancestor, project } = makeAncestorScenario();
  try {
    const foreign = seam(1000, (p) => (p.startsWith(ancestor) ? 1234 : 1000));
    const stderr = captureStderr(() => {
      detectWorkspaceRoot(project, foreign);
    });
    assert.match(stderr, /ignoring workspace marker/);
    assert.ok(stderr.includes(resolve(ancestor)), `notice should name ${resolve(ancestor)}`);
    assert.equal(stderr.match(/ignoring workspace marker/g)!.length, 1, "notice printed exactly once");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("isWindowsDriveRoot: matches a drive root, not a subdirectory", () => {
  assert.equal(isWindowsDriveRoot("C:\\"), true);
  assert.equal(isWindowsDriveRoot("C:/"), true);
  assert.equal(isWindowsDriveRoot("D:"), true);
  assert.equal(isWindowsDriveRoot("C:\\Users"), false);
  assert.equal(isWindowsDriveRoot("/"), false);
  assert.equal(isWindowsDriveRoot("/home/me"), false);
});

test("detectWorkspaceRoot: isolated temp dir without markers resolves to that directory", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-detect-root-iso-"));
  try {
    assert.equal(detectWorkspaceRoot(root), resolve(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("detectWorkspaceRoot: under repo .jaiph/tmp sandbox does not jump to outer repo", () => {
  const repoRoot = process.cwd();
  // Create the gitignored sandbox parent instead of skipping when it is absent.
  const jaiphTmp = join(repoRoot, ".jaiph", "tmp");
  mkdirSync(jaiphTmp, { recursive: true });
  const sandbox = mkdtempSync(join(jaiphTmp, "jaiph-detect-root-sbx-"));
  try {
    assert.equal(detectWorkspaceRoot(sandbox), resolve(sandbox));
    assert.notEqual(resolve(sandbox), resolve(repoRoot));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("detectWorkspaceRoot: normal path inside repo resolves to repository root", () => {
  const repoRoot = process.cwd();
  const sub = join(repoRoot, "src");
  assert.equal(detectWorkspaceRoot(sub), resolve(repoRoot));
});

test("detectWorkspaceRoot: .jaiph config dir does not become workspace root", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-detect-root-jaiph-dir-"));
  try {
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, ".jaiph", ".jaiph"), { recursive: true });
    assert.equal(detectWorkspaceRoot(join(root, ".jaiph")), resolve(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
