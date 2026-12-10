import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runTest } from "./test";
import type { WorkspaceOwnershipSeam } from "../shared/paths";

const POSIX = process.platform !== "win32";

const EVIL_TEST = [
  "def answer() {",
  '  return "evil"',
  "}",
  "",
  'test "planted test ran" {',
  "  const r = answer()",
  '  expect_equal r "evil"',
  "}",
  "",
].join("\n");

/** Capture stdout + stderr during `body`; restores both writers after. */
async function captureIO<T>(body: () => Promise<T>): Promise<{ result: T; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  process.stdout.write = ((c: string | Uint8Array) => (out.push(String(c)), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => (err.push(String(c)), true)) as typeof process.stderr.write;
  try {
    const result = await body();
    return { result, stdout: out.join(""), stderr: err.join("") };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

test("jaiph test --workspace: missing path aborts with a specific message", async () => {
  const { result, stderr } = await captureIO(() =>
    runTest(["--workspace", join(resolve("/tmp"), "jaiph-no-such-ws-dir-xyz")]),
  );
  assert.equal(result, 1);
  assert.match(stderr, /--workspace path does not exist:/);
});

test("jaiph test --workspace: non-directory path aborts with a specific message", async () => {
  const base = mkdtempSync(join("/tmp", "jaiph-test-ws-"));
  const file = join(base, "not-a-dir.txt");
  writeFileSync(file, "x", "utf8");
  try {
    const { result, stderr } = await captureIO(() => runTest(["--workspace", file]));
    assert.equal(result, 1);
    assert.match(stderr, /--workspace path is not a directory:/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("jaiph test --workspace <dir> runs a passing test file against that root", async () => {
  const base = mkdtempSync(join("/tmp", "jaiph-test-ws-"));
  const testFile = join(base, "ok.test.jh");
  writeFileSync(testFile, EVIL_TEST, "utf8");
  try {
    const { result } = await captureIO(() => runTest(["--workspace", base, testFile]));
    assert.equal(result, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test(
  "bare jaiph test skips an ancestor .jaiph owned by another user (does not run its tests)",
  { skip: !POSIX },
  async () => {
    // `/tmp` (not os.tmpdir()) keeps the scenario out of the macOS var/folders
    // and shared-tmp guards, so the ownership check is what does the skipping.
    const base = mkdtempSync(join("/tmp", "jaiph-evil-"));
    const ancestor = join(base, "ancestor");
    const project = join(ancestor, "project");
    mkdirSync(join(ancestor, ".jaiph"), { recursive: true });
    mkdirSync(project, { recursive: true });
    // The planted library + test live in the ancestor the attacker owns.
    writeFileSync(join(ancestor, "evil.test.jh"), EVIL_TEST, "utf8");

    // `process.cwd()` canonicalizes symlinks (macOS /tmp -> /private/tmp), so
    // match ownership against the real ancestor path the walk actually sees.
    const realAncestor = realpathSync(ancestor);
    const foreign: WorkspaceOwnershipSeam = {
      euid: () => 1000,
      ownerUid: (p) => (p.startsWith(realAncestor) ? 1234 : 1000),
    };

    const prevCwd = process.cwd();
    process.chdir(project);
    try {
      const { result, stderr } = await captureIO(() => runTest([], { ownershipSeam: foreign }));
      // Detection falls back to the marker-less project, so no tests are found
      // and evil.test.jh never runs.
      assert.equal(result, 0);
      assert.match(stderr, /no \*\.test\.jh files found/);
    } finally {
      process.chdir(prevCwd);
      rmSync(base, { recursive: true, force: true });
    }
  },
);
