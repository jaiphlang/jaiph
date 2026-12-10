import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { detectWorkspaceRoot } from "../shared/paths";
import { assertAllowedRemoteScheme, REGISTRY_NAME_REGEX } from "./registry";

export type ParseInstallResult =
  | {
      ok: true;
      /** Remaining tokens after `--force` / `--allow-unpinned` / `--workspace` are removed: lib names / URLs. */
      args: string[];
      /** Resolved workspace root: the validated `--workspace` value, else auto-detected from `cwd`. */
      workspaceRoot: string;
    }
  | { ok: false; error: string };

/**
 * Pull `--workspace <dir>` (or `--workspace=<dir>`) out of the install
 * arguments and drop the boolean `--force` / `--allow-unpinned` flags; the rest
 * are lib names / URLs. A `--workspace` value overrides auto-detection and must
 * resolve to an existing directory, matching `jaiph run --workspace` — a
 * missing value, missing path, or non-directory returns `{ ok: false, error }`
 * with a specific message. Without `--workspace`, the root is auto-detected by
 * walking up from `cwd`. (The booleans themselves are read by the caller so the
 * command's accepted flags stay greppable in `install.ts`.)
 */
export function parseInstallArgs(rest: string[], cwd: string): ParseInstallResult {
  let workspaceFlag: string | undefined;
  const args: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]!;
    if (a === "--force" || a === "--allow-unpinned") continue;
    if (a === "--workspace" || a.startsWith("--workspace=")) {
      const val = a.startsWith("--workspace=") ? a.slice("--workspace=".length) : rest[++i];
      if (!val) return { ok: false, error: "--workspace requires a directory path" };
      workspaceFlag = resolve(val);
      continue;
    }
    args.push(a);
  }
  if (workspaceFlag !== undefined) {
    if (!existsSync(workspaceFlag)) {
      return { ok: false, error: `--workspace path does not exist: ${workspaceFlag}` };
    }
    if (!statSync(workspaceFlag).isDirectory()) {
      return { ok: false, error: `--workspace path is not a directory: ${workspaceFlag}` };
    }
  }
  return { ok: true, args, workspaceRoot: workspaceFlag ?? detectWorkspaceRoot(cwd) };
}

export interface LockEntry {
  name: string;
  url: string;
  version?: string;
  commit?: string;
  /** Detached minisign signature over the pinned commit SHA; re-verified on restore when present. */
  signature?: string;
}

export interface LockFile {
  libs: LockEntry[];
}

/** Last path segment of a clone URL, trailing slashes and a trailing `.git` stripped. May be empty/invalid — the caller validates it with `buildLibDir`. */
export function deriveLibName(url: string): string {
  const trimmed = url.replace(/\/+$/, "");
  const lastSegment = trimmed.split("/").pop() ?? trimmed;
  return lastSegment.replace(/\.git$/, "");
}

/**
 * Validate a lib name and return its directory under `libsDir`. The name — a
 * registry name, a URL-derived segment, or a lockfile entry's `name` — must be a
 * single safe path segment matching `REGISTRY_NAME_REGEX` (no `/`, no `.`/`..`,
 * never empty). After `join`, the parent of the result must still be `libsDir`,
 * so a crafted name can never remove or write a path outside `.jaiph/libs/`.
 * Throws naming `label` on any violation; callers run this before any clone or
 * `rmSync`, so a rejected name touches nothing.
 */
export function buildLibDir(name: string, libsDir: string, label: string): string {
  if (!REGISTRY_NAME_REGEX.test(name)) {
    throw new Error(`${label} name "${name}" is invalid — lib names must match ${REGISTRY_NAME_REGEX}`);
  }
  const libDir = join(libsDir, name);
  if (dirname(libDir) !== libsDir) {
    throw new Error(`${label} name "${name}" resolves outside ${libsDir}`);
  }
  return libDir;
}

/**
 * Reject a url or ref that could be read by git as an option (leading `-`) and
 * enforce the scheme allowlist. Keeps attacker-controlled lock/registry/URL
 * values from injecting `--upload-pack=…`-style arguments into `git clone`.
 */
export function assertSafeRemote(url: string, version: string | undefined, name: string): void {
  if (url.startsWith("-")) {
    throw new Error(`lib "${name}" url "${url}" must not start with "-"`);
  }
  if (version !== undefined && version.startsWith("-")) {
    throw new Error(`lib "${name}" ref "${version}" must not start with "-"`);
  }
  assertAllowedRemoteScheme(url, `lib "${name}" url`);
}

/**
 * Refuse to operate when `.jaiph`, `.jaiph/libs`, or `.jaiph/libs.lock` is a
 * symlink, or when `.jaiph/libs` resolves outside `<workspaceRoot>/.jaiph/libs`.
 * `mkdirSync`, `existsSync`, `rmSync`, `git clone`, and `writeFileSync` all follow
 * a symlink at these paths, so a repo that commits one of them as a link could
 * clone into, delete, or write through to a target outside the checkout. The
 * lexical name checks in `buildLibDir` cannot catch this — it is the directory
 * (or lockfile) itself, not a lib name, that escapes. Called before any directory
 * is created, read, removed, or written, so a rejected workspace touches nothing.
 */
export function assertContainedLibsDir(workspaceRoot: string, libsDir: string, lockPath: string): void {
  assertRealDirIfPresent(join(workspaceRoot, ".jaiph"), ".jaiph");
  assertRealDirIfPresent(libsDir, ".jaiph/libs");
  assertNotSymlink(lockPath, ".jaiph/libs.lock");
  // Belt-and-suspenders once the symlinks above are ruled out: the fully resolved
  // libs dir must be exactly <realpath(workspaceRoot)>/.jaiph/libs, so a symlinked
  // ancestor component cannot redirect it out of the checkout either.
  if (existsSync(libsDir)) {
    const expected = join(realpathSync(workspaceRoot), ".jaiph", "libs");
    const actual = realpathSync(libsDir);
    if (actual !== expected) {
      throw new Error(
        `.jaiph/libs resolves to ${actual}, outside ${expected} — refusing to install ` +
          `(a symlinked .jaiph or .jaiph/libs could clone into, delete, or write outside the checkout)`,
      );
    }
  }
}

/** Throw if `path` exists and is a symlink or a non-directory; a missing path is fine (install creates it). */
function assertRealDirIfPresent(path: string, label: string): void {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return; // does not exist — nothing to guard yet
  }
  if (st.isSymbolicLink()) {
    throw new Error(
      `${label} is a symlink — refusing to install ` +
        `(it could redirect clones, deletes, or writes outside the checkout); remove the link and re-run`,
    );
  }
  if (!st.isDirectory()) {
    throw new Error(`${label} exists but is not a directory — refusing to install`);
  }
}

/** Throw if `path` is a symlink (including a dangling one; `lstat` does not follow it); a missing path is fine. */
function assertNotSymlink(path: string, label: string): void {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return; // does not exist — nothing to guard yet
  }
  if (st.isSymbolicLink()) {
    throw new Error(
      `${label} is a symlink — refusing to write it ` +
        `(it could redirect the lockfile write outside the checkout); remove the link and re-run`,
    );
  }
}

export function readLockFile(lockPath: string): LockFile {
  if (!existsSync(lockPath)) {
    return { libs: [] };
  }
  return validateLockShape(JSON.parse(readFileSync(lockPath, "utf8")), lockPath);
}

/**
 * Write the lockfile atomically: serialize to a temp file in the same directory,
 * then rename it over `libs.lock`. `renameSync` replaces the target in place (and,
 * unlike a direct `writeFileSync`, does not follow it when it is a symlink — though
 * a symlinked `libs.lock` is already refused up front by `assertContainedLibsDir`).
 */
export function writeLockFile(lockPath: string, lock: LockFile): void {
  const tmpPath = join(dirname(lockPath), `.libs.lock.tmp-${process.pid}`);
  writeFileSync(tmpPath, JSON.stringify(lock, null, 2) + "\n", "utf8");
  renameSync(tmpPath, lockPath);
}

/** Replace the lock entry with the same `name` if present, else append it. */
export function upsertLockEntry(lock: LockFile, entry: LockEntry): void {
  const idx = lock.libs.findIndex((e) => e.name === entry.name);
  if (idx >= 0) {
    lock.libs[idx] = entry;
  } else {
    lock.libs.push(entry);
  }
}

/**
 * Shape-check a parsed lockfile before any entry is acted on: `libs` must be an
 * array, each entry an object with a non-empty string `name` and `url` and
 * optional string `version` / `commit` / `signature`. A malformed lockfile is an
 * error naming the offending entry — the caller aborts and nothing is cloned or
 * removed, so an attacker-supplied lockfile cannot drive a clone from a value of
 * the wrong type.
 */
function validateLockShape(parsed: unknown, lockPath: string): LockFile {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`invalid lockfile ${lockPath}: top-level must be an object`);
  }
  const libs = (parsed as { libs?: unknown }).libs;
  if (!Array.isArray(libs)) {
    throw new Error(`invalid lockfile ${lockPath}: "libs" must be an array`);
  }
  const out: LockEntry[] = [];
  for (let i = 0; i < libs.length; i++) {
    const raw = libs[i];
    if (typeof raw !== "object" || raw === null) {
      throw new Error(`invalid lockfile ${lockPath}: entry ${i} must be an object`);
    }
    const { name, url } = raw as Record<string, unknown>;
    if (typeof name !== "string" || name.length === 0) {
      throw new Error(`invalid lockfile ${lockPath}: entry ${i} missing string "name"`);
    }
    if (typeof url !== "string" || url.length === 0) {
      throw new Error(`invalid lockfile ${lockPath}: entry "${name}" missing string "url"`);
    }
    const entry: LockEntry = { name, url };
    for (const key of ["version", "commit", "signature"] as const) {
      const val = (raw as Record<string, unknown>)[key];
      if (val === undefined) continue;
      if (typeof val !== "string") {
        throw new Error(`invalid lockfile ${lockPath}: entry "${name}" "${key}" must be a string`);
      }
      entry[key] = val;
    }
    out.push(entry);
  }
  return { libs: out };
}
