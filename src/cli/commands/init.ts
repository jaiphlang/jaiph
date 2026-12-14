import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { colorPalette } from "../shared/errors";
import { loadInstalledSkillContent } from "../shared/paths";
import { hasHelpFlag } from "../shared/usage";

const INIT_USAGE =
  "Usage: jaiph init [workspace-path]\n\n" +
  "Initialize a Jaiph workspace under <workspace-path> (defaults to the current\n" +
  "directory). Writes .jaiph/bootstrap.jh, .jaiph/.gitignore, and .jaiph/SKILL.md.\n\n" +
  "  -h, --help      show this help\n\n" +
  "Example:\n" +
  "  jaiph init\n";

const BOOTSTRAP_TEMPLATE = `#!/usr/bin/env jaiph

# Bootstraps Jaiph for this repository.
export def main() {
  const bootstrap_summary = prompt """
    You are bootstrapping Jaiph for this repository.
    First, read the Jaiph agent bootstrap guide at:
    .jaiph/SKILL.md
    Follow that guide and Jaiph language rules exactly.
    Perform these tasks in order:
    1) Analyze repository structure, languages, package manager, and build/test/lint commands.
    2) Detect existing contribution conventions (branching, commit style, CI checks).
    3) Create or update Jaiph files under .jaiph/ for safe feature implementation, including:
       - preflight checks (clean git state, branch guards when relevant)
       - implementation def
       - verification def (tests/lint/build)
    4) Keep defs minimal, composable, and specific to this project.
    5) Print a short usage guide with exact jaiph run commands.
    6) End your response with:
       - WHAT CHANGED: files touched and key edits
       - WHY: tie each edit to repository structure, tests, or isolation needs
  """
  log "Bootstrap summary (what changed and why):"
  log "\${bootstrap_summary}"
}
`;

/** Ignores ephemeral dirs under `.jaiph/`; kept in-repo so defs and libs stay tracked. */
const JAIPH_DIR_GITIGNORE_TEMPLATE = "runs\ntmp\n";

/** `O_NOFOLLOW` is undefined on native Windows; there the lstat checks below are the only guard. */
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

function isRealDirectory(path: string): boolean {
  const st = lstatOrUndefined(path);
  return st !== undefined && !st.isSymbolicLink() && st.isDirectory();
}

/**
 * `.jaiph` must be a real directory inside the workspace, never a symlink
 * (to a directory or dangling) or another file type. Checked with lstat before
 * and after mkdir so a link planted by a cloned repository is refused, not
 * followed. Returns an error message, or undefined when the directory is safe.
 */
function ensureRealJaiphDir(jaiphDir: string): string | undefined {
  const refusal =
    "jaiph init: .jaiph is not a real directory (symlink or other file type); refusing to write. Remove it, then run again.";
  if (lstatOrUndefined(jaiphDir) === undefined) {
    try {
      mkdirSync(jaiphDir);
    } catch {
      return refusal;
    }
  }
  return isRealDirectory(jaiphDir) ? undefined : refusal;
}

/** Error message for an existing target that is not a regular file (symlink, directory, FIFO, ...). */
function nonRegularTargetError(path: string, label: string): string | undefined {
  const st = lstatOrUndefined(path);
  if (st === undefined || st.isFile()) return undefined;
  return `jaiph init: ${label} is not a regular file (symlink or other file type); refusing to write. Remove it, then run again.`;
}

/** Open without following a final symlink and confirm the descriptor is a regular file. */
function openRegular(path: string, flags: number, mode?: number): number {
  const fd = openSync(path, flags | O_NOFOLLOW, mode);
  if (!fstatSync(fd).isFile()) {
    closeSync(fd);
    throw new Error(`jaiph init: ${path} is not a regular file; refusing to write.`);
  }
  return fd;
}

/** Existing regular-file content, or undefined when the target does not exist. */
function readExisting(path: string): string | undefined {
  if (lstatOrUndefined(path) === undefined) return undefined;
  const fd = openRegular(path, constants.O_RDONLY);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Create or truncate `path` with `O_NOFOLLOW`; when `mode` is given, fchmod the descriptor. */
function writeNoFollow(path: string, content: string, mode?: number): void {
  const fd = openRegular(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, mode ?? 0o666);
  try {
    writeSync(fd, content, null, "utf8");
    if (mode !== undefined) fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
}

/** Make an existing regular file executable via its descriptor, never a path chmod. */
function makeExecutableNoFollow(path: string): void {
  const fd = openRegular(path, constants.O_RDONLY);
  try {
    fchmodSync(fd, 0o755);
  } finally {
    closeSync(fd);
  }
}

export function runInit(rest: string[]): number {
  if (hasHelpFlag(rest)) {
    process.stdout.write(INIT_USAGE);
    return 0;
  }
  const workspaceArg = rest[0] ?? ".";
  const workspaceRoot = resolve(workspaceArg);
  let stats;
  try {
    stats = statSync(workspaceRoot);
  } catch {
    process.stderr.write(`jaiph init: cannot read ${workspaceArg}\n`);
    return 1;
  }
  if (!stats.isDirectory()) {
    process.stderr.write(`jaiph init expects a directory path, got: ${workspaceArg}\n`);
    return 1;
  }

  const jaiphDir = join(workspaceRoot, ".jaiph");
  const gitignorePath = join(jaiphDir, ".gitignore");
  const bootstrapPath = join(jaiphDir, "bootstrap.jh");
  const skillPath = join(jaiphDir, "SKILL.md");
  const palette = colorPalette();

  const gitignoreLabel = join(".jaiph", ".gitignore");
  const bootstrapLabel = join(".jaiph", "bootstrap.jh");
  const skillLabel = join(".jaiph", "SKILL.md");

  process.stdout.write("\n");
  process.stdout.write("Jaiph init\n");
  process.stdout.write("\n");
  // Refuse a non-real .jaiph and every non-regular target before writing anything.
  const refusal =
    ensureRealJaiphDir(jaiphDir) ??
    nonRegularTargetError(gitignorePath, gitignoreLabel) ??
    nonRegularTargetError(bootstrapPath, bootstrapLabel) ??
    nonRegularTargetError(skillPath, skillLabel);
  if (refusal !== undefined) {
    process.stderr.write(`${refusal}\n`);
    return 1;
  }

  let createdGitignore = false;
  const existingGitignore = readExisting(gitignorePath);
  if (existingGitignore !== undefined) {
    if (existingGitignore !== JAIPH_DIR_GITIGNORE_TEMPLATE) {
      process.stderr.write(
        `jaiph init: ${gitignoreLabel} exists with unexpected content; refusing to overwrite. Remove or replace it, then run again.\n`,
      );
      return 1;
    }
  } else {
    writeNoFollow(gitignorePath, JAIPH_DIR_GITIGNORE_TEMPLATE);
    createdGitignore = true;
  }

  let createdBootstrap = false;
  const existingBootstrap = readExisting(bootstrapPath);
  if (existingBootstrap !== undefined) {
    if (existingBootstrap !== BOOTSTRAP_TEMPLATE) {
      process.stderr.write(
        `jaiph init: ${bootstrapLabel} exists with unexpected content; refusing to overwrite. Remove or replace it, then run again.\n`,
      );
      return 1;
    }
    makeExecutableNoFollow(bootstrapPath);
  } else {
    process.stdout.write(`${palette.dim}▸ Creating ${bootstrapLabel} in ${workspaceRoot}...${palette.reset}\n`);
    writeNoFollow(bootstrapPath, BOOTSTRAP_TEMPLATE, 0o755);
    createdBootstrap = true;
  }

  writeNoFollow(skillPath, loadInstalledSkillContent());

  process.stdout.write(`${palette.green}✓ Initialized ${join(".jaiph", "bootstrap.jh")}${palette.reset}\n`);
  if (createdGitignore) {
    process.stdout.write(`${palette.green}✓ Created ${join(".jaiph", ".gitignore")}${palette.reset}\n`);
  } else {
    process.stdout.write(
      `${palette.dim}▸ Note: ${join(".jaiph", ".gitignore")} already matched the template; left unchanged.${palette.reset}\n`,
    );
  }
  if (!createdBootstrap) {
    process.stdout.write(`${palette.dim}▸ Note: bootstrap file already existed; left unchanged.${palette.reset}\n`);
  }
  process.stdout.write(`${palette.green}✓ Wrote ${join(".jaiph", "SKILL.md")} from installation${palette.reset}\n`);
  process.stdout.write("\n");
  process.stdout.write("Try:\n");
  process.stdout.write("  ./.jaiph/bootstrap.jh\n");
  process.stdout.write("\n");
  process.stdout.write("This asks an agent to analyze the project and scaffold recommended files.\n");
  process.stdout.write(
    "Ephemeral paths (`.jaiph/runs/`, `.jaiph/tmp/`) are ignored via `.jaiph/.gitignore`; commit `.jh` files and the rest of `.jaiph/` as usual.\n",
  );
  process.stdout.write("\n");
  return 0;
}
