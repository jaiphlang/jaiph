import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirname } from "node:path";
import { isNpmManagedCli, runUse } from "./use";

/**
 * `jaiph use` shells out to a network installer on the happy path, so these
 * tests exercise the arg-guard branches (which return before any spawn) and
 * the spawn-status passthrough via a harmless `JAIPH_INSTALL_COMMAND` override
 * — no network access.
 */
function captureStreams(): { restore: () => void; stderr: () => string; stdout: () => string } {
  let err = "";
  let out = "";
  const origErr = process.stderr.write;
  const origOut = process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  return {
    restore: () => {
      process.stderr.write = origErr;
      process.stdout.write = origOut;
    },
    stderr: () => err,
    stdout: () => out,
  };
}

test("runUse: missing version returns 1 with guidance", () => {
  const cap = captureStreams();
  try {
    assert.equal(runUse([]), 1);
    assert.match(cap.stderr(), /requires a version/);
  } finally {
    cap.restore();
  }
});

test("runUse: whitespace-only version is rejected as empty", () => {
  const cap = captureStreams();
  try {
    assert.equal(runUse(["   "]), 1);
    assert.match(cap.stderr(), /non-empty version/);
  } finally {
    cap.restore();
  }
});

test("runUse: --help prints usage and returns 0", () => {
  const cap = captureStreams();
  try {
    assert.equal(runUse(["--help"]), 0);
    assert.match(cap.stdout(), /Usage: jaiph use/);
  } finally {
    cap.restore();
  }
});

test("runUse: propagates the install command exit status (nightly)", () => {
  const prev = process.env.JAIPH_INSTALL_COMMAND;
  process.env.JAIPH_INSTALL_COMMAND = "exit 0";
  const cap = captureStreams();
  try {
    assert.equal(runUse(["nightly"]), 0);
    assert.match(cap.stdout(), /Reinstalling Jaiph from ref 'nightly'/);
  } finally {
    cap.restore();
    if (prev === undefined) delete process.env.JAIPH_INSTALL_COMMAND;
    else process.env.JAIPH_INSTALL_COMMAND = prev;
  }
});

test("runUse: non-zero install status is returned to the caller", () => {
  const prev = process.env.JAIPH_INSTALL_COMMAND;
  process.env.JAIPH_INSTALL_COMMAND = "exit 7";
  const cap = captureStreams();
  try {
    assert.equal(runUse(["1.2.3"]), 7);
    // a bare X.Y.Z version is normalized to a v-prefixed ref
    assert.match(cap.stdout(), /Reinstalling Jaiph from ref 'v1\.2\.3'/);
  } finally {
    cap.restore();
    if (prev === undefined) delete process.env.JAIPH_INSTALL_COMMAND;
    else process.env.JAIPH_INSTALL_COMMAND = prev;
  }
});

/**
 * Verified default path (finding M-11): with no JAIPH_INSTALL_COMMAND override,
 * `jaiph use` downloads the install script and its published sha256 from
 * JAIPH_SITE, verifies the two match, and only then executes the script. A
 * local file:// "site" keeps these tests network-free.
 */
function makeSite(scriptBody: string, opts?: { tamper?: boolean; noSha?: boolean }): string {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-use-site-"));
  const scriptPath = join(dir, "install");
  writeFileSync(scriptPath, scriptBody);
  chmodSync(scriptPath, 0o755);
  const sha = createHash("sha256").update(scriptBody).digest("hex");
  if (!opts?.noSha) {
    writeFileSync(join(dir, "install.sha256"), `${sha}  install\n`);
  }
  if (opts?.tamper) {
    // Publish the checksum, then change the script so it no longer matches.
    writeFileSync(scriptPath, `${scriptBody}\necho tampered\n`);
    chmodSync(scriptPath, 0o755);
  }
  return dir;
}

function withVerifiedInstallEnv(site: string, fn: () => void): void {
  const prevCmd = process.env.JAIPH_INSTALL_COMMAND;
  const prevSite = process.env.JAIPH_SITE;
  delete process.env.JAIPH_INSTALL_COMMAND; // force the verified default path
  process.env.JAIPH_SITE = `file://${site}`;
  try {
    fn();
  } finally {
    if (prevCmd === undefined) delete process.env.JAIPH_INSTALL_COMMAND;
    else process.env.JAIPH_INSTALL_COMMAND = prevCmd;
    if (prevSite === undefined) delete process.env.JAIPH_SITE;
    else process.env.JAIPH_SITE = prevSite;
  }
}

test("runUse: verified default path accepts a matching install script", () => {
  const site = makeSite("#!/usr/bin/env bash\nexit 0\n");
  const cap = captureStreams();
  withVerifiedInstallEnv(site, () => {
    try {
      assert.equal(runUse(["nightly"]), 0);
      assert.match(cap.stdout(), /Install script verified/);
    } finally {
      cap.restore();
    }
  });
});

test("runUse: verified default path rejects a tampered install script", () => {
  const site = makeSite("#!/usr/bin/env bash\nexit 0\n", { tamper: true });
  const cap = captureStreams();
  withVerifiedInstallEnv(site, () => {
    try {
      assert.equal(runUse(["nightly"]), 1);
      assert.match(cap.stderr(), /integrity check failed/);
    } finally {
      cap.restore();
    }
  });
});

test("runUse: verified default path fails closed when install.sha256 is missing", () => {
  const site = makeSite("#!/usr/bin/env bash\nexit 0\n", { noSha: true });
  const cap = captureStreams();
  withVerifiedInstallEnv(site, () => {
    try {
      assert.equal(runUse(["nightly"]), 1);
      assert.match(cap.stderr(), /unverified install script/);
    } finally {
      cap.restore();
    }
  });
});

// ── npm-aware install detection ───────────────────────────────────────────────

test("isNpmManagedCli: a node_modules/jaiph path is npm-managed (global, local, npx)", () => {
  // POSIX global install
  assert.equal(
    isNpmManagedCli("/usr/local/lib/node_modules/jaiph/dist/src/cli/commands/use.js"),
    true,
  );
  // nvm-style global prefix
  assert.equal(
    isNpmManagedCli("/home/u/.nvm/versions/node/v20.11.0/lib/node_modules/jaiph/dist/src/cli.js"),
    true,
  );
  // local project dependency
  assert.equal(isNpmManagedCli("/home/u/app/node_modules/jaiph/dist/src/cli.js"), true);
  // Windows global install (backslash separators)
  assert.equal(
    isNpmManagedCli("C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\jaiph\\dist\\src\\cli.js"),
    true,
  );
});

test("isNpmManagedCli: a standalone-binary or repo path is not npm-managed", () => {
  // curl/PowerShell installer target
  assert.equal(isNpmManagedCli("/home/u/.local/bin/jaiph"), false);
  // Windows standalone install
  assert.equal(isNpmManagedCli("C:\\Users\\u\\AppData\\Local\\jaiph\\bin\\jaiph.exe"), false);
  // in-repo dev run (node dist/src/cli.js)
  assert.equal(isNpmManagedCli("/home/u/projects/jaiph/dist/src/cli/commands/use.js"), false);
  // a different package that merely has "jaiph" in a file name is not a match
  assert.equal(isNpmManagedCli("/home/u/app/node_modules/jaiph-helper/dist/cli.js"), false);
});

test("isNpmManagedCli: the npm global prefix makes a path npm-managed even without node_modules/jaiph", () => {
  assert.equal(isNpmManagedCli("/opt/node/lib/jaiph/cli.js", "/opt/node"), true);
  assert.equal(isNpmManagedCli("/opt/node", "/opt/node/"), true);
  // a standalone binary outside the prefix stays non-npm
  assert.equal(isNpmManagedCli("/home/u/.local/bin/jaiph", "/opt/node"), false);
});

/**
 * Drive `runUse` down the npm-managed branch by pointing npm's global prefix at
 * the directory the compiled CLI actually runs from, so the prefix check matches
 * the running module's real path without mocking the filesystem.
 */
function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("runUse: an npm-managed install prints the npm command and exits non-zero", () => {
  const cap = captureStreams();
  withEnv({ JAIPH_INSTALL_COMMAND: undefined, npm_config_prefix: dirname(__filename) }, () => {
    try {
      assert.equal(runUse(["1.2.3"]), 1);
      assert.match(cap.stderr(), /installed from npm/);
      assert.match(cap.stderr(), /npm i -g jaiph@1\.2\.3/);
      // It must not start the binary installer flow.
      assert.doesNotMatch(cap.stdout(), /Reinstalling Jaiph/);
    } finally {
      cap.restore();
    }
  });
});

test("runUse: an npm-managed install says nightly is binary-only, not on npm", () => {
  const cap = captureStreams();
  withEnv({ JAIPH_INSTALL_COMMAND: undefined, npm_config_prefix: dirname(__filename) }, () => {
    try {
      assert.equal(runUse(["nightly"]), 1);
      assert.match(cap.stderr(), /Nightly builds are not published to npm/);
      assert.doesNotMatch(cap.stderr(), /npm i -g/);
      assert.match(cap.stderr(), /--force/);
    } finally {
      cap.restore();
    }
  });
});

test("runUse: --force overrides the npm guard and proceeds to the verified install", () => {
  const site = makeSite("#!/usr/bin/env bash\nexit 0\n");
  const cap = captureStreams();
  withEnv(
    { JAIPH_INSTALL_COMMAND: undefined, npm_config_prefix: dirname(__filename), JAIPH_SITE: `file://${site}` },
    () => {
      try {
        assert.equal(runUse(["1.2.3", "--force"]), 0);
        assert.match(cap.stdout(), /Reinstalling Jaiph from ref 'v1\.2\.3'/);
        assert.match(cap.stdout(), /Install script verified/);
        assert.doesNotMatch(cap.stderr(), /installed from npm/);
      } finally {
        cap.restore();
      }
    },
  );
});
