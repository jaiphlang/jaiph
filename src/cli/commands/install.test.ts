import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { buildGitCloneArgs, parseUrlAndVersion, runInstall, type CloneRunner, type CloneOutcome, type InstallSpec } from "./install";
import { makeMinisignFixture } from "../../../test-infra/minisign-fixture";

/**
 * Run a body with JAIPH_REGISTRY set to `value`. Restore the prior value
 * (including absent) on exit. Wraps each registry-dependent test so they can
 * share the global env without leaking between cases.
 */
async function withRegistry<T>(value: string, body: () => Promise<T>): Promise<T> {
  const prev = process.env.JAIPH_REGISTRY;
  process.env.JAIPH_REGISTRY = value;
  try {
    return await body();
  } finally {
    if (prev === undefined) {
      delete process.env.JAIPH_REGISTRY;
    } else {
      process.env.JAIPH_REGISTRY = prev;
    }
  }
}

function writeRegistryFile(dir: string, libs: Record<string, { url: string; description: string }>): string {
  const path = join(dir, "registry.json");
  writeFileSync(path, JSON.stringify({ libs }), "utf8");
  return path;
}

/** Capture process.stderr writes during `body`. Restores the prior writer on exit. */
async function captureStderr<T>(body: () => Promise<T>): Promise<{ result: T; stderr: string }> {
  const chunks: string[] = [];
  const orig = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    const result = await body();
    return { result, stderr: chunks.join("") };
  } finally {
    process.stderr.write = orig;
  }
}

const CLI_PATH = join(__dirname, "../../../src/cli.js");

test("parseUrlAndVersion: https repo.git@ref (tag or branch)", () => {
  assert.deepEqual(parseUrlAndVersion("https://github.com/you/queue-lib.git@v1.0"), {
    url: "https://github.com/you/queue-lib.git",
    version: "v1.0",
  });
  assert.deepEqual(parseUrlAndVersion("https://a/b/c.git@feature/xyz"), {
    url: "https://a/b/c.git",
    version: "feature/xyz",
  });
});

test("parseUrlAndVersion: git@host:path.git@ref", () => {
  assert.deepEqual(parseUrlAndVersion("git@github.com:org/repo.git@main"), {
    url: "git@github.com:org/repo.git",
    version: "main",
  });
});

test("parseUrlAndVersion: schemaless path@ref when no : before @", () => {
  assert.deepEqual(parseUrlAndVersion("acme/queue-lib@v0.1"), {
    url: "acme/queue-lib",
    version: "v0.1",
  });
});

function makeTempProject(): string {
  const dir = join(tmpdir(), `jaiph-install-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  // Initialize git repo so detectWorkspaceRoot works
  execSync("git init", { cwd: dir, stdio: "pipe" });
  return dir;
}

function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

test("install: corrupt lockfile produces an error", () => {
  const dir = makeTempProject();
  try {
    const jaiPhDir = join(dir, ".jaiph");
    mkdirSync(jaiPhDir, { recursive: true });
    writeFileSync(join(jaiPhDir, "libs.lock"), "NOT VALID JSON{{{", "utf8");

    // runInstall with no args reads the lockfile
    // This should throw because JSON.parse fails on corrupt data
    assert.throws(
      () => {
        execSync(`node ${CLI_PATH} install`, {
          cwd: dir,
          stdio: "pipe",
          env: { ...process.env, HOME: dir },
        });
      },
      /./,  // any error
      "corrupt lockfile should cause install to fail",
    );
  } finally {
    cleanup(dir);
  }
});

test("install: missing lockfile shows no libs message", () => {
  const dir = makeTempProject();
  try {
    const result = execSync(`node ${CLI_PATH} install`, {
      cwd: dir,
      stdio: "pipe",
      encoding: "utf8",
    });
    assert.ok(result.includes("No libs in lockfile"), "should report empty lockfile");
  } finally {
    cleanup(dir);
  }
});

test("install: missing libraries clone concurrently", async () => {
  const dir = makeTempProject();
  try {
    let active = 0;
    let maxActive = 0;
    const cloneRunner: CloneRunner = async (spec: InstallSpec): Promise<CloneOutcome> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      // Mimic git clone side effect so the lib directory is materialized.
      // Post-clone hygiene requires at least one .jh file in the tree.
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      await new Promise((resolve) => setTimeout(resolve, 30));
      active -= 1;
      return { spec, ok: true };
    };

    const code = await runInstall(
      [
        "https://example.com/alpha.git",
        "https://example.com/beta.git",
        "https://example.com/gamma.git",
      ],
      { cwd: dir, cloneRunner, concurrency: 4 },
    );

    assert.equal(code, 0);
    assert.ok(maxActive >= 2, `expected overlapping clones; observed peak ${maxActive}`);

    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as {
      libs: { name: string }[];
    };
    assert.deepEqual(
      lock.libs.map((e) => e.name).sort(),
      ["alpha", "beta", "gamma"],
      "all three should land in the lockfile",
    );
  } finally {
    cleanup(dir);
  }
});

test("install: explicit warm path skips existing directories without invoking git", async () => {
  const dir = makeTempProject();
  try {
    const libDir = join(dir, ".jaiph", "libs", "alpha");
    mkdirSync(libDir, { recursive: true });
    writeFileSync(join(libDir, "sentinel"), "warm\n", "utf8");

    let callCount = 0;
    const cloneRunner: CloneRunner = async (spec) => {
      callCount += 1;
      return { spec, ok: true };
    };

    const code = await runInstall(["https://example.com/alpha.git"], { cwd: dir, cloneRunner });

    assert.equal(code, 0);
    assert.equal(callCount, 0, "cloneRunner must not be called when target dir exists and --force is absent");
    assert.equal(readFileSync(join(libDir, "sentinel"), "utf8"), "warm\n");
  } finally {
    cleanup(dir);
  }
});

test("install: restore-from-lock warm path skips existing directories without invoking git", async () => {
  const dir = makeTempProject();
  try {
    const lockPath = join(dir, ".jaiph", "libs.lock");
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(
      lockPath,
      JSON.stringify({
        libs: [
          { name: "alpha", url: "https://example.com/alpha.git", commit: "a".repeat(40) },
          { name: "beta", url: "https://example.com/beta.git", commit: "b".repeat(40) },
        ],
      }) + "\n",
      "utf8",
    );
    const alphaDir = join(dir, ".jaiph", "libs", "alpha");
    const betaDir = join(dir, ".jaiph", "libs", "beta");
    mkdirSync(alphaDir, { recursive: true });
    mkdirSync(betaDir, { recursive: true });
    writeFileSync(join(alphaDir, "sentinel"), "alpha-warm\n", "utf8");
    writeFileSync(join(betaDir, "sentinel"), "beta-warm\n", "utf8");

    let callCount = 0;
    const cloneRunner: CloneRunner = async (spec) => {
      callCount += 1;
      return { spec, ok: true };
    };

    const code = await runInstall([], { cwd: dir, cloneRunner });

    assert.equal(code, 0);
    assert.equal(callCount, 0, "cloneRunner must not be called for restore-from-lock warm path");
    // restore-from-lock with no args must not invent new lock entries; pre-existing two stay.
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { libs: { name: string }[] };
    assert.deepEqual(lock.libs.map((e) => e.name).sort(), ["alpha", "beta"]);
    assert.equal(readFileSync(join(alphaDir, "sentinel"), "utf8"), "alpha-warm\n");
    assert.equal(readFileSync(join(betaDir, "sentinel"), "utf8"), "beta-warm\n");
  } finally {
    cleanup(dir);
  }
});

test("install: invalid remote/path failure exits non-zero and does not lock the failed lib", async () => {
  const dir = makeTempProject();
  try {
    const bogus = join(dir, "does-not-exist-bogus-remote");
    const code = await runInstall([bogus], { cwd: dir });

    assert.notEqual(code, 0, "invalid remote/path must exit non-zero");
    const lockPath = join(dir, ".jaiph", "libs.lock");
    assert.ok(existsSync(lockPath), "lockfile is written but should not contain failed entries");
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { libs: { name: string }[] };
    assert.equal(lock.libs.length, 0, "failed clone must not produce a lock entry");
    assert.ok(
      !existsSync(join(dir, ".jaiph", "libs", "does-not-exist-bogus-remote")),
      "no lib directory should remain after a failed clone",
    );
  } finally {
    cleanup(dir);
  }
});

test("install: unknown ref failure exits non-zero and does not lock the failed lib", async () => {
  const dir = makeTempProject();
  try {
    // Create a local repo with one commit so clone-from-path is valid, but the ref is not.
    const remoteDir = join(dir, "remote-repo");
    mkdirSync(remoteDir, { recursive: true });
    execSync("git init", { cwd: remoteDir, stdio: "pipe" });
    writeFileSync(join(remoteDir, "README"), "hi\n", "utf8");
    execSync("git add README", { cwd: remoteDir, stdio: "pipe" });
    execSync(
      `git -c user.email=test@example.com -c user.name=test commit -m init`,
      { cwd: remoteDir, stdio: "pipe" },
    );

    const code = await runInstall([`${remoteDir}@nonexistent-ref-xyz`], { cwd: dir });

    assert.notEqual(code, 0, "unknown ref must exit non-zero");
    const lockPath = join(dir, ".jaiph", "libs.lock");
    assert.ok(existsSync(lockPath));
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { libs: { name: string }[] };
    assert.equal(lock.libs.length, 0, "unknown-ref clone must not produce a lock entry");
  } finally {
    cleanup(dir);
  }
});

test("install: bare registry name installs into .jaiph/libs/<name>/ regardless of url last segment", async () => {
  const dir = makeTempProject();
  try {
    // The stub cloner materializes no .git, so post-clone commit capture is
    // undefined; a pinned entry would fail (pin unverifiable), so this name-
    // resolution case uses an unpinned entry with --allow-unpinned.
    const registryPath = writeRawRegistryFile(dir, {
      mylib: { url: "https://example.com/some-other-repo-name.git", description: "demo" },
    });

    const seen: InstallSpec[] = [];
    const cloneRunner: CloneRunner = async (spec) => {
      seen.push(spec);
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const code = await withRegistry(registryPath, () =>
      runInstall(["mylib", "--allow-unpinned"], { cwd: dir, cloneRunner }),
    );

    assert.equal(code, 0);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.name, "mylib");
    assert.equal(seen[0]!.url, "https://example.com/some-other-repo-name.git");
    assert.equal(seen[0]!.libDir, join(dir, ".jaiph", "libs", "mylib"));

    assert.ok(existsSync(join(dir, ".jaiph", "libs", "mylib")), "lib dir uses registry name, not url segment");
    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as {
      libs: { name: string; url: string }[];
    };
    assert.equal(lock.libs.length, 1);
    assert.equal(lock.libs[0]!.name, "mylib");
    assert.equal(lock.libs[0]!.url, "https://example.com/some-other-repo-name.git");
  } finally {
    cleanup(dir);
  }
});

test("install: name@version forwards version to clone runner and records it in lock", async () => {
  const dir = makeTempProject();
  try {
    // Unpinned entry (+ --allow-unpinned) so the stub cloner's missing .git does
    // not trip the pin-unverifiable check; this case only asserts version forwarding.
    const registryPath = writeRawRegistryFile(dir, {
      mylib: { url: "https://example.com/mylib.git", description: "demo" },
    });

    let observed: InstallSpec | undefined;
    const cloneRunner: CloneRunner = async (spec) => {
      observed = spec;
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const code = await withRegistry(registryPath, () =>
      runInstall(["mylib@v1.2", "--allow-unpinned"], { cwd: dir, cloneRunner }),
    );

    assert.equal(code, 0);
    assert.equal(observed?.version, "v1.2");
    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as {
      libs: { name: string; version?: string }[];
    };
    assert.equal(lock.libs[0]!.version, "v1.2");
  } finally {
    cleanup(dir);
  }
});

test("install: unknown registry name fails with actionable message naming the source", async () => {
  const dir = makeTempProject();
  try {
    const registryPath = writeRegistryFile(dir, {
      other: { url: "https://example.com/other.git", description: "demo" },
    });

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["missing"], { cwd: dir })),
    );

    assert.notEqual(code, 0);
    assert.ok(
      stderr.includes(`lib "missing" not found in registry ${registryPath}`),
      `expected unknown-name error naming the source; got: ${stderr}`,
    );
  } finally {
    cleanup(dir);
  }
});

test("install: unreadable registry source fails with message naming source and cause", async () => {
  const dir = makeTempProject();
  try {
    const missingPath = join(dir, "no-such-registry.json");

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(missingPath, () => runInstall(["mylib"], { cwd: dir })),
    );

    assert.notEqual(code, 0);
    assert.ok(stderr.includes(missingPath), `expected error naming registry source; got: ${stderr}`);
    assert.ok(stderr.includes("failed to read registry"), `expected read-failure message; got: ${stderr}`);
  } finally {
    cleanup(dir);
  }
});

test("install: invalid registry JSON fails with message naming source and cause", async () => {
  const dir = makeTempProject();
  try {
    const registryPath = join(dir, "registry.json");
    writeFileSync(registryPath, "{ not valid json", "utf8");

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["mylib"], { cwd: dir })),
    );

    assert.notEqual(code, 0);
    assert.ok(stderr.includes(registryPath), `expected error naming registry source; got: ${stderr}`);
    assert.ok(stderr.includes("failed to parse registry"), `expected parse-failure message; got: ${stderr}`);
  } finally {
    cleanup(dir);
  }
});

test("install: restore-from-lock never reads the registry", async () => {
  const dir = makeTempProject();
  try {
    // Real fixture repos so the pinned commits have a readable HEAD (the default
    // clone runner, which exercises the real restore path end to end).
    const alpha = makeFixtureRepo(dir, "alpha-src");
    const beta = makeFixtureRepo(dir, "beta-src");
    const lockPath = join(dir, ".jaiph", "libs.lock");
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(
      lockPath,
      JSON.stringify({
        libs: [
          { name: "alpha", url: alpha, commit: gitHead(alpha) },
          { name: "beta", url: beta, commit: gitHead(beta) },
        ],
      }) + "\n",
      "utf8",
    );

    // Point JAIPH_REGISTRY at a path that does not exist. If restore touched
    // the registry, the load would fail. Restore must succeed regardless.
    const bogusRegistry = join(dir, "nope-no-registry-here.json");
    const code = await withRegistry(bogusRegistry, () => runInstall([], { cwd: dir }));

    assert.equal(code, 0, "restore-from-lock must succeed without contacting the registry");
    assert.ok(existsSync(join(dir, ".jaiph", "libs", "alpha", "main.jh")), "alpha must be restored");
    assert.ok(existsSync(join(dir, ".jaiph", "libs", "beta", "main.jh")), "beta must be restored");
  } finally {
    cleanup(dir);
  }
});

/**
 * Build a local git repo at <parent>/<name> usable as a clone source for
 * tests. `withJh` controls whether the seed commit includes a `*.jh` file
 * (set false to exercise the "not a jaiph library" path). `tag` optionally
 * tags the seed commit so the test can `clone --branch <tag>`.
 */
function makeFixtureRepo(
  parent: string,
  name: string,
  opts: { withJh?: boolean; tag?: string } = {},
): string {
  const repoDir = join(parent, name);
  mkdirSync(repoDir, { recursive: true });
  execSync("git init", { cwd: repoDir, stdio: "pipe" });
  execSync("git config user.email test@example.com", { cwd: repoDir, stdio: "pipe" });
  execSync("git config user.name test", { cwd: repoDir, stdio: "pipe" });
  if (opts.withJh !== false) {
    writeFileSync(join(repoDir, "main.jh"), "export def main { log \"hi\" }\n", "utf8");
  } else {
    writeFileSync(join(repoDir, "README"), "no jh here\n", "utf8");
  }
  execSync("git add -A", { cwd: repoDir, stdio: "pipe" });
  execSync("git commit -m init", { cwd: repoDir, stdio: "pipe" });
  if (opts.tag) execSync(`git tag ${opts.tag}`, { cwd: repoDir, stdio: "pipe" });
  return repoDir;
}

function gitHead(dir: string): string {
  return execSync("git rev-parse HEAD", { cwd: dir, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();
}

test("install: strips .git after clone and records 40-char commit in lockfile", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-alpha");
    const expectedSha = gitHead(remote);

    const code = await runInstall([remote], { cwd: dir });

    assert.equal(code, 0, "install must succeed");
    const libDir = join(dir, ".jaiph", "libs", "remote-alpha");
    assert.ok(existsSync(libDir), "lib dir should exist");
    assert.ok(
      !existsSync(join(libDir, ".git")),
      ".git directory must be removed from installed lib",
    );

    const lock = JSON.parse(
      readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8"),
    ) as { libs: { name: string; commit?: string }[] };
    assert.equal(lock.libs.length, 1);
    assert.equal(lock.libs[0]!.name, "remote-alpha");
    assert.match(
      lock.libs[0]!.commit ?? "",
      /^[0-9a-f]{40}$/,
      "lock entry must record a 40-char commit",
    );
    assert.equal(lock.libs[0]!.commit, expectedSha);
  } finally {
    cleanup(dir);
  }
});

test("install: restore detects moved tag and fails with both SHAs", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-beta", { tag: "v1" });
    const firstSha = gitHead(remote);

    const firstCode = await runInstall([`${remote}@v1`], { cwd: dir });
    assert.equal(firstCode, 0, "initial install must succeed");

    const lockPath = join(dir, ".jaiph", "libs.lock");
    const lockAfterFirst = JSON.parse(readFileSync(lockPath, "utf8")) as {
      libs: { name: string; commit?: string; version?: string }[];
    };
    assert.equal(lockAfterFirst.libs[0]!.commit, firstSha);

    // Move the tag to a new commit in the source repo.
    writeFileSync(join(remote, "second.jh"), "export def main { log \"two\" }\n", "utf8");
    execSync("git add -A", { cwd: remote, stdio: "pipe" });
    execSync("git commit -m second", { cwd: remote, stdio: "pipe" });
    execSync("git tag -d v1", { cwd: remote, stdio: "pipe" });
    execSync("git tag v1", { cwd: remote, stdio: "pipe" });
    const secondSha = gitHead(remote);
    assert.notEqual(firstSha, secondSha);

    // Remove the installed copy so restore must re-clone.
    const libDir = join(dir, ".jaiph", "libs", "remote-beta");
    rmSync(libDir, { recursive: true, force: true });

    const { result: restoreCode, stderr } = await captureStderr(() =>
      runInstall([], { cwd: dir }),
    );

    assert.notEqual(restoreCode, 0, "restore must exit non-zero on commit mismatch");
    assert.ok(stderr.includes(firstSha), `expected locked SHA in stderr; got: ${stderr}`);
    assert.ok(stderr.includes(secondSha), `expected cloned SHA in stderr; got: ${stderr}`);
    assert.ok(!existsSync(libDir), "lib dir must be removed after mismatch");
  } finally {
    cleanup(dir);
  }
});

test("install: fixture repo with no .jh modules fails and leaves no lib dir or lock entry", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-empty", { withJh: false });

    const { result: code, stderr } = await captureStderr(() =>
      runInstall([remote], { cwd: dir }),
    );

    assert.notEqual(code, 0, "install must exit non-zero when no .jh modules are present");
    assert.ok(
      stderr.includes('lib "remote-empty" contains no .jh modules — not a jaiph library?'),
      `expected no-modules error; got: ${stderr}`,
    );
    assert.ok(
      !existsSync(join(dir, ".jaiph", "libs", "remote-empty")),
      "lib dir must be removed on no-jh failure",
    );
    const lockPath = join(dir, ".jaiph", "libs.lock");
    assert.ok(existsSync(lockPath));
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { libs: { name: string }[] };
    assert.equal(lock.libs.length, 0, "no lock entry must be written for no-jh failure");
  } finally {
    cleanup(dir);
  }
});

test("install: lockfile entry without commit field is refused on restore", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-gamma");

    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(
      join(dir, ".jaiph", "libs.lock"),
      JSON.stringify({ libs: [{ name: "remote-gamma", url: remote }] }) + "\n",
      "utf8",
    );

    const { result: code, stderr } = await captureStderr(() => runInstall([], { cwd: dir }));

    assert.notEqual(code, 0, "restore of an unpinned lock entry (no commit) must exit non-zero");
    assert.ok(stderr.includes("has no pinned commit"), `expected unpinned refusal; got: ${stderr}`);
    assert.ok(
      !existsSync(join(dir, ".jaiph", "libs", "remote-gamma")),
      "refused entry must not leave a lib directory",
    );
  } finally {
    cleanup(dir);
  }
});

/** Write a registry index file with arbitrary entry fields (for pinned-commit / signature cases). */
function writeRawRegistryFile(dir: string, libs: Record<string, Record<string, unknown>>): string {
  const path = join(dir, "registry.json");
  writeFileSync(path, JSON.stringify({ libs }), "utf8");
  return path;
}

test("install: registry-pinned commit mismatch fails the install and locks nothing", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-pin");
    const wrongSha = "0".repeat(40);
    const registryPath = writeRawRegistryFile(dir, {
      pinned: { url: remote, description: "demo", commit: wrongSha },
    });

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["pinned"], { cwd: dir })),
    );

    assert.notEqual(code, 0, "pinned-commit mismatch must exit non-zero");
    assert.ok(stderr.includes(wrongSha), `expected locked SHA in stderr; got: ${stderr}`);
    assert.ok(stderr.includes("commit mismatch"), `expected commit-mismatch message; got: ${stderr}`);
    assert.ok(!existsSync(join(dir, ".jaiph", "libs", "pinned")), "lib dir must be removed on mismatch");
    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as { libs: unknown[] };
    assert.equal(lock.libs.length, 0, "mismatch must not produce a lock entry");
  } finally {
    cleanup(dir);
  }
});

test("install: registry-pinned commit that matches the cloned HEAD succeeds", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-pin-ok");
    const registryPath = writeRawRegistryFile(dir, {
      pinned: { url: remote, description: "demo", commit: gitHead(remote) },
    });

    const code = await withRegistry(registryPath, () => runInstall(["pinned"], { cwd: dir }));
    assert.equal(code, 0, "matching pinned commit must install");
  } finally {
    cleanup(dir);
  }
});

test("install: registry entry with no pinned commit is refused and clones nothing", async () => {
  const dir = makeTempProject();
  try {
    const registryPath = writeRawRegistryFile(dir, {
      unpinned: { url: "https://example.com/unpinned.git", description: "demo" },
    });

    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      return { spec, ok: true };
    };

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["unpinned"], { cwd: dir, cloneRunner })),
    );

    assert.notEqual(code, 0, "unpinned registry entry must exit non-zero");
    assert.ok(stderr.includes("has no pinned commit"), `expected unpinned refusal; got: ${stderr}`);
    assert.ok(stderr.includes("--allow-unpinned"), `expected override hint; got: ${stderr}`);
    assert.equal(called, false, "clone must not run for a refused unpinned entry");
    assert.ok(!existsSync(join(dir, ".jaiph", "libs", "unpinned")), "no lib dir for a refused entry");
    // The refusal happens in the resolve phase, before any lockfile is written.
    assert.ok(!existsSync(join(dir, ".jaiph", "libs.lock")), "refused entry must not write a lockfile");
  } finally {
    cleanup(dir);
  }
});

test("install: --allow-unpinned installs an unpinned registry entry with a warning", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-unpinned");
    const registryPath = writeRawRegistryFile(dir, {
      unpinned: { url: remote, description: "demo" },
    });

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["unpinned", "--allow-unpinned"], { cwd: dir })),
    );

    assert.equal(code, 0, "--allow-unpinned must install the unpinned entry");
    assert.ok(stderr.includes("without a pinned commit"), `expected unpinned warning; got: ${stderr}`);
    assert.ok(existsSync(join(dir, ".jaiph", "libs", "unpinned", "main.jh")), "unpinned lib must land on disk");
  } finally {
    cleanup(dir);
  }
});

test("install: http:// URL argument is rejected before any clone", async () => {
  const dir = makeTempProject();
  try {
    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      return { spec, ok: true };
    };
    const { result: code, stderr } = await captureStderr(() =>
      runInstall(["http://example.com/x.git"], { cwd: dir, cloneRunner }),
    );
    assert.notEqual(code, 0, "http:// source must exit non-zero");
    assert.ok(stderr.includes('disallowed scheme "http://"'), `expected scheme rejection; got: ${stderr}`);
    assert.equal(called, false, "clone must not run for a disallowed scheme");
  } finally {
    cleanup(dir);
  }
});

test("install: invalid detached library signature fails the install closed", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-sig");
    const fx = makeMinisignFixture();
    // Sign the WRONG message so verification of the cloned commit SHA fails closed,
    // even though the trusted registry key is the one that signed it.
    const badSignature = fx.sign(Buffer.from("not the commit sha"));
    const registryPath = writeRawRegistryFile(dir, {
      signed: { url: remote, description: "demo", commit: gitHead(remote), signature: badSignature },
    });

    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["signed"], { cwd: dir, registryPublicKey: fx.publicKey })),
    );

    assert.notEqual(code, 0, "invalid signature must exit non-zero");
    assert.ok(stderr.includes("signature verification failed"), `expected signature failure; got: ${stderr}`);
    assert.ok(!existsSync(join(dir, ".jaiph", "libs", "signed")), "lib dir must be removed on signature failure");
    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as { libs: unknown[] };
    assert.equal(lock.libs.length, 0, "signature failure must not produce a lock entry");
  } finally {
    cleanup(dir);
  }
});

test("install: detached library signature that verifies against the trusted registry key installs", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-sig-ok");
    const trusted = makeMinisignFixture();
    const goodSignature = trusted.sign(Buffer.from(gitHead(remote), "utf8"));
    const registryPath = writeRawRegistryFile(dir, {
      signed: { url: remote, description: "demo", commit: gitHead(remote), signature: goodSignature },
    });

    // The trusted key is supplied by the caller, not by the entry (happy path).
    const code = await withRegistry(registryPath, () =>
      runInstall(["signed"], { cwd: dir, registryPublicKey: trusted.publicKey }),
    );
    assert.equal(code, 0, "signature under the trusted key must install");
    assert.ok(existsSync(join(dir, ".jaiph", "libs", "signed", "main.jh")), "signed lib must land on disk");
  } finally {
    cleanup(dir);
  }
});

test("install: lock persists the registry signature and restore re-verifies it", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-sig-lock");
    const trusted = makeMinisignFixture();
    const goodSignature = trusted.sign(Buffer.from(gitHead(remote), "utf8"));
    const registryPath = writeRawRegistryFile(dir, {
      signed: { url: remote, description: "demo", commit: gitHead(remote), signature: goodSignature },
    });

    const code = await withRegistry(registryPath, () =>
      runInstall(["signed"], { cwd: dir, registryPublicKey: trusted.publicKey }),
    );
    assert.equal(code, 0, "named install with a valid signature must succeed");

    const lockPath = join(dir, ".jaiph", "libs.lock");
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as {
      libs: { name: string; commit?: string; signature?: string }[];
    };
    assert.equal(
      lock.libs[0]!.signature,
      goodSignature,
      ".jaiph/libs.lock must persist the registry signature",
    );

    // Delete the installed copy and corrupt the stored signature, then restore.
    const libDir = join(dir, ".jaiph", "libs", "signed");
    rmSync(libDir, { recursive: true, force: true });
    const corrupted = {
      libs: lock.libs.map((e) => ({ ...e, signature: "untrusted comment: tampered\nAAAA\n" })),
    };
    writeFileSync(lockPath, JSON.stringify(corrupted) + "\n", "utf8");

    const { result: restoreCode, stderr } = await captureStderr(() =>
      runInstall([], { cwd: dir, registryPublicKey: trusted.publicKey }),
    );

    assert.notEqual(restoreCode, 0, "restore with a corrupted stored signature must exit non-zero");
    assert.ok(stderr.includes("signature verification failed"), `expected signature failure; got: ${stderr}`);
    assert.ok(!existsSync(libDir), "lib dir must be removed after a signature failure on restore");
  } finally {
    cleanup(dir);
  }
});

test("install: restore of an entry with a matching commit and no signature succeeds", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-nosig");

    // First install pins the real commit and records no signature.
    const firstCode = await runInstall([remote], { cwd: dir });
    assert.equal(firstCode, 0, "initial install must succeed");

    const lockPath = join(dir, ".jaiph", "libs.lock");
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as {
      libs: { name: string; commit?: string; signature?: string }[];
    };
    assert.match(lock.libs[0]!.commit ?? "", /^[0-9a-f]{40}$/, "lock must pin a commit");
    assert.equal(lock.libs[0]!.signature, undefined, "no signature is recorded for an unsigned source");

    // Delete the installed copy and restore purely from the lock (matching commit, no signature).
    const libDir = join(dir, ".jaiph", "libs", "remote-nosig");
    rmSync(libDir, { recursive: true, force: true });

    const restoreCode = await runInstall([], { cwd: dir });
    assert.equal(restoreCode, 0, "restore of a commit-pinned, unsigned entry must succeed");
    assert.ok(existsSync(join(libDir, "main.jh")), "lib must be restored on disk");
    assert.ok(!existsSync(join(libDir, ".git")), ".git must be stripped on restore");
  } finally {
    cleanup(dir);
  }
});

test("install: entry-supplied publicKey cannot authenticate its own signature (verifies against embedded key only)", async () => {
  const dir = makeTempProject();
  try {
    const remote = makeFixtureRepo(dir, "remote-evil");
    // Attacker controls the entry: they forge a VALID signature over the real
    // commit under their OWN key and supply that key in the entry. Verification
    // must use the embedded trusted key (the default), so the forgery is rejected.
    const attacker = makeMinisignFixture();
    const forged = attacker.sign(Buffer.from(gitHead(remote), "utf8"));
    const registryPath = writeRawRegistryFile(dir, {
      signed: {
        url: remote,
        description: "demo",
        commit: gitHead(remote),
        signature: forged,
        publicKey: attacker.publicKey,
      },
    });

    // No registryPublicKey override => the embedded project key is used, which
    // did not sign `forged`; a valid signature under the entry's own key is not
    // enough to install.
    const { result: code, stderr } = await captureStderr(() =>
      withRegistry(registryPath, () => runInstall(["signed"], { cwd: dir })),
    );

    assert.notEqual(code, 0, "entry-supplied key must not authenticate its own signature");
    assert.ok(stderr.includes("signature verification failed"), `expected signature failure; got: ${stderr}`);
    assert.ok(!existsSync(join(dir, ".jaiph", "libs", "signed")), "lib dir must be removed on signature failure");
    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as { libs: unknown[] };
    assert.equal(lock.libs.length, 0, "rejected forgery must not produce a lock entry");
  } finally {
    cleanup(dir);
  }
});

test("install: malicious lockfile names are rejected without touching paths outside .jaiph/libs/<name>", async () => {
  for (const badName of ["../x", "a/b", "", ".", ".."]) {
    const dir = makeTempProject();
    // Sentinel directory beside the workspace: a `../…` escape would land here.
    const sentinel = join(dirname(dir), `sentinel-${Math.random().toString(36).slice(2)}`);
    mkdirSync(sentinel, { recursive: true });
    writeFileSync(join(sentinel, "marker"), "keep\n", "utf8");
    try {
      mkdirSync(join(dir, ".jaiph"), { recursive: true });
      writeFileSync(
        join(dir, ".jaiph", "libs.lock"),
        JSON.stringify({ libs: [{ name: badName, url: "https://example.com/x.git", commit: "a".repeat(40) }] }),
        "utf8",
      );

      let called = false;
      const cloneRunner: CloneRunner = async (spec) => {
        called = true;
        return { spec, ok: true };
      };

      // `--force` would normally rmSync the target dir before cloning; a bad name
      // must be rejected before that happens.
      const { result: code } = await captureStderr(() =>
        runInstall(["--force"], { cwd: dir, cloneRunner }),
      );

      assert.notEqual(code, 0, `lock name ${JSON.stringify(badName)} must be rejected`);
      assert.equal(called, false, `clone must not run for lock name ${JSON.stringify(badName)}`);
      assert.ok(existsSync(join(sentinel, "marker")), "sentinel beside workspace must be untouched");
      assert.ok(existsSync(join(dir, ".jaiph", "libs")), ".jaiph/libs must not be removed");
    } finally {
      cleanup(dir);
      cleanup(sentinel);
    }
  }
});

test("install: --force URL with a trailing slash installs to libs/<segment>", async () => {
  const dir = makeTempProject();
  try {
    const seen: InstallSpec[] = [];
    const cloneRunner: CloneRunner = async (spec) => {
      seen.push(spec);
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const code = await runInstall(["--force", "https://example.com/you/lib/"], { cwd: dir, cloneRunner });

    assert.equal(code, 0, "trailing-slash URL must install");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.name, "lib", "name is the last path segment, trailing slash stripped");
    assert.equal(seen[0]!.libDir, join(dir, ".jaiph", "libs", "lib"));
    assert.ok(existsSync(join(dir, ".jaiph", "libs", "lib", "lib.jh")));
  } finally {
    cleanup(dir);
  }
});

test("install: URL deriving an invalid name fails and leaves other libs in place", async () => {
  const dir = makeTempProject();
  try {
    // Pre-existing installed lib that must survive the failure.
    const otherDir = join(dir, ".jaiph", "libs", "other");
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, "sentinel"), "keep\n", "utf8");

    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      return { spec, ok: true };
    };

    // Derives the segment ".." — not a valid lib name.
    const { result: code, stderr } = await captureStderr(() =>
      runInstall(["--force", "https://example.com/you/.."], { cwd: dir, cloneRunner }),
    );

    assert.notEqual(code, 0, "URL deriving an invalid name must fail");
    assert.ok(stderr.includes("is invalid"), `expected invalid-name error; got: ${stderr}`);
    assert.equal(called, false, "clone must not run for an invalid derived name");
    assert.equal(readFileSync(join(otherDir, "sentinel"), "utf8"), "keep\n", "other lib must survive");
  } finally {
    cleanup(dir);
  }
});

test("install: lock entry with an http:// url is rejected before any clone", async () => {
  const dir = makeTempProject();
  try {
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(
      join(dir, ".jaiph", "libs.lock"),
      JSON.stringify({ libs: [{ name: "alpha", url: "http://example.com/x.git", commit: "a".repeat(40) }] }),
      "utf8",
    );

    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      return { spec, ok: true };
    };

    const { result: code, stderr } = await captureStderr(() => runInstall([], { cwd: dir, cloneRunner }));

    assert.notEqual(code, 0, "http:// lock url must be rejected");
    assert.ok(stderr.includes('disallowed scheme "http://"'), `expected scheme rejection; got: ${stderr}`);
    assert.equal(called, false, "clone must not run for a disallowed lock url");
  } finally {
    cleanup(dir);
  }
});

test("install: a pinned commit whose HEAD cannot be read fails the install", async () => {
  const dir = makeTempProject();
  try {
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    writeFileSync(
      join(dir, ".jaiph", "libs.lock"),
      JSON.stringify({ libs: [{ name: "alpha", url: "https://example.com/alpha.git", commit: "a".repeat(40) }] }),
      "utf8",
    );
    // Clone succeeds and has a .jh module but leaves no .git, so HEAD is unreadable.
    const cloneRunner: CloneRunner = async (spec) => {
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const { result: code, stderr } = await captureStderr(() => runInstall([], { cwd: dir, cloneRunner }));

    assert.notEqual(code, 0, "pin set + unreadable HEAD must fail");
    assert.ok(stderr.includes("could not be read"), `expected unreadable-commit error; got: ${stderr}`);
    assert.ok(!existsSync(join(dir, ".jaiph", "libs", "alpha")), "lib dir must be removed when the pin cannot be verified");
  } finally {
    cleanup(dir);
  }
});

test("install: url and ref starting with - are rejected and git argv has -- before the url", async () => {
  const dir = makeTempProject();
  try {
    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      return { spec, ok: true };
    };

    const urlCase = await captureStderr(() =>
      runInstall(["--upload-pack=x"], { cwd: dir, cloneRunner }),
    );
    assert.notEqual(urlCase.result, 0, "a url starting with - must be rejected");
    assert.ok(urlCase.stderr.includes('must not start with "-"'), `expected dash rejection; got: ${urlCase.stderr}`);

    const refCase = await captureStderr(() =>
      runInstall(["https://example.com/repo.git@-x"], { cwd: dir, cloneRunner }),
    );
    assert.notEqual(refCase.result, 0, "a ref starting with - must be rejected");
    assert.ok(refCase.stderr.includes('must not start with "-"'), `expected dash rejection; got: ${refCase.stderr}`);

    assert.equal(called, false, "clone must not run for a dash-prefixed url or ref");

    // The default git argv separates options from positionals with `--`.
    const argv = buildGitCloneArgs({
      name: "x",
      url: "https://example.com/x.git",
      libDir: "/tmp/x",
    });
    const sep = argv.indexOf("--");
    assert.ok(sep >= 0, "git argv must contain a -- separator");
    assert.equal(argv[sep + 1], "https://example.com/x.git", "-- must come directly before the url");
    assert.ok(sep < argv.indexOf("https://example.com/x.git"), "-- must precede the url");
  } finally {
    cleanup(dir);
  }
});

test("install: skipping an existing lib leaves the lockfile byte-identical", async () => {
  const dir = makeTempProject();
  try {
    const libDir = join(dir, ".jaiph", "libs", "alpha");
    mkdirSync(libDir, { recursive: true });
    writeFileSync(join(libDir, "lib.jh"), "", "utf8");

    const lockPath = join(dir, ".jaiph", "libs.lock");
    const original =
      JSON.stringify(
        { libs: [{ name: "alpha", url: "https://example.com/alpha.git", version: "v1", commit: "a".repeat(40) }] },
        null,
        2,
      ) + "\n";
    writeFileSync(lockPath, original, "utf8");

    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      return { spec, ok: true };
    };

    // Re-install at a new @version: the dir exists so the lib is skipped, and the
    // existing lock entry (old commit, old version) must be preserved verbatim.
    const code = await runInstall(["https://example.com/alpha.git@v2"], { cwd: dir, cloneRunner });

    assert.equal(code, 0);
    assert.equal(called, false, "existing dir must be skipped without cloning");
    assert.equal(readFileSync(lockPath, "utf8"), original, "skipped lib must leave the lockfile byte-identical");
  } finally {
    cleanup(dir);
  }
});

test("install: a symlinked .jaiph/libs is refused — restore clones nothing there and --force deletes nothing there", async () => {
  const dir = makeTempProject();
  // Outside directory the committed symlink points at, beside the workspace.
  const target = join(dirname(dir), `outside-libs-${Math.random().toString(36).slice(2)}`);
  try {
    // A pre-existing lib in the target whose files a naive --force would delete.
    const existingLib = join(target, "alpha");
    mkdirSync(existingLib, { recursive: true });
    writeFileSync(join(existingLib, "sentinel"), "keep\n", "utf8");

    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    symlinkSync(target, join(dir, ".jaiph", "libs"), "dir");

    // alpha already exists in the target (the --force deletion case); beta is
    // missing, so absent the guard restore would clone it into the target.
    writeFileSync(
      join(dir, ".jaiph", "libs.lock"),
      JSON.stringify({
        libs: [
          { name: "alpha", url: "https://example.com/alpha.git", commit: "a".repeat(40) },
          { name: "beta", url: "https://example.com/beta.git", commit: "b".repeat(40) },
        ],
      }) + "\n",
      "utf8",
    );

    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const restore = await captureStderr(() => runInstall([], { cwd: dir, cloneRunner }));
    assert.notEqual(restore.result, 0, "restore must refuse a symlinked .jaiph/libs");
    assert.ok(restore.stderr.includes("symlink"), `expected symlink refusal; got: ${restore.stderr}`);
    assert.equal(called, false, "no clone may run through a symlinked .jaiph/libs");
    assert.ok(!existsSync(join(target, "beta")), "nothing may be cloned into the symlink target");

    const forced = await captureStderr(() => runInstall(["--force"], { cwd: dir, cloneRunner }));
    assert.notEqual(forced.result, 0, "--force must also refuse a symlinked .jaiph/libs");
    assert.equal(called, false, "no clone may run under --force either");
    assert.ok(existsSync(join(existingLib, "sentinel")), "an existing dir in the symlink target must survive --force");
    assert.equal(readFileSync(join(existingLib, "sentinel"), "utf8"), "keep\n", "its contents must be untouched");
  } finally {
    cleanup(dir);
    cleanup(target);
  }
});

test("install: a symlinked .jaiph is refused with no clone", async () => {
  const dir = makeTempProject();
  const target = join(dirname(dir), `outside-jaiph-${Math.random().toString(36).slice(2)}`);
  try {
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(dir, ".jaiph"), "dir");

    let called = false;
    const cloneRunner: CloneRunner = async (spec) => {
      called = true;
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const { result: code, stderr } = await captureStderr(() =>
      runInstall(["https://example.com/alpha.git"], { cwd: dir, cloneRunner }),
    );

    assert.notEqual(code, 0, "a symlinked .jaiph must be refused");
    assert.ok(stderr.includes("symlink"), `expected symlink refusal; got: ${stderr}`);
    assert.equal(called, false, "no clone may run through a symlinked .jaiph");
    assert.ok(!existsSync(join(target, "libs")), "nothing may be created in the .jaiph symlink target");
  } finally {
    cleanup(dir);
    cleanup(target);
  }
});

test("install: a dangling symlinked libs.lock is refused and writes no file at the target", async () => {
  const dir = makeTempProject();
  const target = join(dirname(dir), `outside-lock-${Math.random().toString(36).slice(2)}.json`);
  try {
    const remote = makeFixtureRepo(dir, "remote-lock");
    mkdirSync(join(dir, ".jaiph"), { recursive: true });
    // Dangling: the target does not exist yet, so a write-through would create it.
    symlinkSync(target, join(dir, ".jaiph", "libs.lock"));
    assert.ok(!existsSync(target), "precondition: the link target must not exist yet");

    const { result: code, stderr } = await captureStderr(() => runInstall([remote], { cwd: dir }));

    assert.notEqual(code, 0, "a symlinked libs.lock must be refused");
    assert.ok(stderr.includes("symlink"), `expected symlink refusal; got: ${stderr}`);
    assert.ok(!existsSync(target), "no lockfile may be written through the symlink to its target");
    assert.ok(
      !existsSync(join(dir, ".jaiph", "libs", "remote-lock")),
      "nothing may be cloned once the symlinked lockfile is refused",
    );
  } finally {
    cleanup(dir);
    cleanup(target);
  }
});

test("install: mixed success and failure locks only the successful libs", async () => {
  const dir = makeTempProject();
  try {
    const cloneRunner: CloneRunner = async (spec) => {
      if (spec.name === "bad") {
        return { spec, ok: false, message: "simulated failure" };
      }
      mkdirSync(spec.libDir, { recursive: true });
      writeFileSync(join(spec.libDir, "lib.jh"), "", "utf8");
      return { spec, ok: true };
    };

    const code = await runInstall(
      ["https://example.com/good.git", "https://example.com/bad.git", "https://example.com/also-good.git"],
      { cwd: dir, cloneRunner, concurrency: 4 },
    );

    assert.notEqual(code, 0, "any failure must propagate non-zero exit");
    const lock = JSON.parse(readFileSync(join(dir, ".jaiph", "libs.lock"), "utf8")) as {
      libs: { name: string }[];
    };
    assert.deepEqual(lock.libs.map((e) => e.name).sort(), ["also-good", "good"]);
  } finally {
    cleanup(dir);
  }
});

/** Capture process.stdout writes during `body`. Restores the prior writer on exit. */
async function captureStdout<T>(body: () => Promise<T>): Promise<{ result: T; stdout: string }> {
  const chunks: string[] = [];
  const orig = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const result = await body();
    return { result, stdout: chunks.join("") };
  } finally {
    process.stdout.write = orig;
  }
}

test("install --workspace <dir> uses that root for .jaiph/libs, not cwd", async () => {
  const cwdDir = makeTempProject();
  const wsDir = makeTempProject();
  try {
    const { result } = await captureStdout(() => runInstall(["--workspace", wsDir], { cwd: cwdDir }));
    assert.equal(result, 0);
    assert.ok(existsSync(join(wsDir, ".jaiph", "libs")), "libs dir created under --workspace root");
    assert.ok(!existsSync(join(cwdDir, ".jaiph", "libs")), "cwd root is not used when --workspace is given");
  } finally {
    cleanup(cwdDir);
    cleanup(wsDir);
  }
});

test("install --workspace: missing path aborts with a specific message", async () => {
  const missing = join(tmpdir(), `jaiph-install-no-ws-${Date.now()}`);
  const { result, stderr } = await captureStderr(() => runInstall(["--workspace", missing]));
  assert.equal(result, 1);
  assert.match(stderr, /--workspace path does not exist:/);
});

test("install --workspace: non-directory path aborts with a specific message", async () => {
  const dir = makeTempProject();
  const file = join(dir, "not-a-dir.txt");
  writeFileSync(file, "x", "utf8");
  try {
    const { result, stderr } = await captureStderr(() => runInstall(["--workspace", file]));
    assert.equal(result, 1);
    assert.match(stderr, /--workspace path is not a directory:/);
  } finally {
    cleanup(dir);
  }
});
