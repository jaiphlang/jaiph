import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasHelpFlag } from "../shared/usage";

const USE_USAGE =
  "Usage: jaiph use <version|nightly> [--force]\n\n" +
  "Reinstall the jaiph CLI at a specific version tag, or 'nightly'.\n\n" +
  "  --force         install the standalone binary even from an npm install\n" +
  "  -h, --help      show this help\n\n" +
  "When jaiph was installed from npm, this prints the matching\n" +
  "`npm i -g jaiph@<version>` command instead of downloading a binary\n" +
  "(nightly is not on npm; use --force for the nightly binary).\n\n" +
  "Example:\n" +
  "  jaiph use nightly\n";

/**
 * Whether the running CLI lives inside an npm install of jaiph. npm always nests
 * the package under a `node_modules/jaiph` directory (a global `-g` install, a
 * local dependency, or the `npx` cache); a global install additionally sits under
 * the npm global prefix. The curl / PowerShell installers and the Bun standalone
 * binary never land under `node_modules/jaiph`, so this distinguishes an
 * npm-managed CLI — which `jaiph use` must not shadow by dropping a standalone
 * binary onto `PATH` — from a standalone one. `cliRealPath` is the symlink-resolved
 * path of the running CLI; `npmGlobalPrefix` is npm's global prefix when known
 * (e.g. `process.env.npm_config_prefix`).
 */
export function isNpmManagedCli(cliRealPath: string, npmGlobalPrefix?: string): boolean {
  const segments = cliRealPath.split(/[\\/]+/);
  for (let i = 0; i + 1 < segments.length; i++) {
    if (segments[i] === "node_modules" && segments[i + 1] === "jaiph") {
      return true;
    }
  }
  const prefix = (npmGlobalPrefix ?? "").trim();
  if (prefix) {
    const base = prefix.replace(/[\\/]+$/, "").replace(/\\/g, "/");
    const normPath = cliRealPath.replace(/\\/g, "/");
    if (normPath === base || normPath.startsWith(`${base}/`)) {
      return true;
    }
  }
  return false;
}

/** The symlink-resolved path of the running CLI (this compiled module). */
function runningCliRealPath(): string {
  try {
    return realpathSync(__filename);
  } catch {
    return __filename;
  }
}


function toInstallRef(version: string): string | undefined {
  const trimmed = version.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === "nightly") {
    return "nightly";
  }
  return `v${trimmed}`;
}

// Default bootstrap: fetch the install script AND its published sha256, verify,
// then run it — instead of piping `curl … | bash` (finding M-11). A missing or
// mismatched checksum fails closed, so a tampered bootstrap script is rejected.
// JAIPH_SITE overrides the base URL (default https://jaiph.org), matching docs/run.
function runVerifiedInstall(ref: string): number {
  const site = (process.env.JAIPH_SITE ?? "").trim() || "https://jaiph.org";
  const tmp = mkdtempSync(join(tmpdir(), "jaiph-use-"));
  const scriptPath = join(tmp, "install");
  const sumPath = join(tmp, "install.sha256");
  try {
    const dl = (url: string, out: string): boolean =>
      spawnSync("curl", ["-fsSL", url, "-o", out], { stdio: ["ignore", "ignore", "inherit"] }).status === 0;
    if (!dl(`${site}/install`, scriptPath)) {
      process.stderr.write(`Failed to download ${site}/install\n`);
      return 1;
    }
    if (!dl(`${site}/install.sha256`, sumPath)) {
      process.stderr.write(
        `Failed to download ${site}/install.sha256 — refusing to run an unverified install script.\n`,
      );
      return 1;
    }
    const expected = readFileSync(sumPath, "utf8").trim().split(/\s+/)[0] ?? "";
    const actual = createHash("sha256").update(readFileSync(scriptPath)).digest("hex");
    if (!expected || expected !== actual) {
      process.stderr.write(
        `Install script integrity check failed (expected ${expected || "<none>"}, got ${actual}).\n` +
          "The bootstrap script does not match its published checksum; aborting.\n",
      );
      return 1;
    }
    process.stdout.write("Install script verified\n");
    const result = spawnSync("bash", [scriptPath], {
      stdio: "inherit",
      env: { ...process.env, JAIPH_REPO_REF: ref },
    });
    if (typeof result.status === "number") {
      return result.status;
    }
    if (result.error) {
      process.stderr.write(`${result.error.message}\n`);
    }
    return 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function runUse(rest: string[]): number {
  if (hasHelpFlag(rest)) {
    process.stdout.write(USE_USAGE);
    return 0;
  }
  const force = rest.includes("--force");
  const version = rest.find((a) => !a.startsWith("-"));
  if (!version) {
    process.stderr.write("jaiph use requires a version (e.g. X.Y.Z) or 'nightly'\n");
    return 1;
  }
  const ref = toInstallRef(version);
  if (!ref) {
    process.stderr.write("jaiph use requires a non-empty version or 'nightly'\n");
    return 1;
  }

  // An explicit JAIPH_INSTALL_COMMAND is an operator override (forks, offline
  // bundles, local scripts) and runs as-is. The default path verifies the
  // fetched install script before executing it.
  const installCommand = process.env.JAIPH_INSTALL_COMMAND;

  // npm-managed install: the standalone-binary installer would drop a second
  // `jaiph` onto PATH that shadows the npm copy, so refuse and point at npm
  // instead. `--force` or JAIPH_INSTALL_COMMAND opts back into the installer.
  if (!force && !installCommand && isNpmManagedCli(runningCliRealPath(), process.env.npm_config_prefix)) {
    const howTo =
      ref === "nightly"
        ? "Nightly builds are not published to npm; they ship as standalone binaries only.\n\n"
        : `Reinstall with npm instead:\n\n  npm i -g jaiph@${version.trim()}\n\n`;
    process.stderr.write(
      "jaiph was installed from npm, so `jaiph use` will not download a standalone binary\n" +
        "(it would shadow the npm-managed `jaiph` on PATH). " +
        howTo +
        "Re-run with --force to install the standalone binary anyway, or set\n" +
        "JAIPH_INSTALL_COMMAND to run a custom installer.\n",
    );
    return 1;
  }

  process.stdout.write(`Reinstalling Jaiph from ref '${ref}'...\n`);

  if (!installCommand) {
    return runVerifiedInstall(ref);
  }
  const result = spawnSync("bash", ["-c", installCommand], {
    stdio: "inherit",
    env: { ...process.env, JAIPH_REPO_REF: ref },
  });
  if (typeof result.status === "number") {
    return result.status;
  }
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
  }
  return 1;
}
