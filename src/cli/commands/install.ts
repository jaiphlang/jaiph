import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { colorPalette } from "../shared/errors";
import { detectWorkspaceRoot } from "../shared/paths";
import { hasHelpFlag } from "../shared/usage";
import {
  assertAllowedRemoteScheme,
  DEFAULT_REGISTRY_URL,
  EMBEDDED_REGISTRY_PUBKEY,
  isRegistryNameArg,
  loadRegistryIndex,
  parseNameArg,
  registrySource,
  verifyMinisign,
  type RegistryIndex,
} from "./registry";
import {
  assertContainedLibsDir,
  assertSafeRemote,
  buildLibDir,
  deriveLibName,
  readLockFile,
  type LockEntry,
  type LockFile,
} from "./install-validate";

const INSTALL_USAGE =
  "Usage: jaiph install [--force] [<name[@version]> | <repo-url[@version]> ...]\n\n" +
  "Names are resolved via the registry (JAIPH_REGISTRY env var, else " +
  `${DEFAULT_REGISTRY_URL}).\n` +
  "Names match /^[A-Za-z0-9_-]+(@<version>)?$/; anything containing '/' or ':' is\n" +
  "treated as a git clone URL. Each lib lands in .jaiph/libs/<name>/ and is\n" +
  "recorded in .jaiph/libs.lock. With no args, restore every library listed in\n" +
  "the lockfile (the registry is never read on restore).\n\n" +
  "  --force         delete existing clone and re-clone\n" +
  "  --allow-unpinned  install a registry entry that has no pinned commit (prints a warning)\n" +
  "  -h, --help      show this help\n\n" +
  "Environment:\n" +
  "  JAIPH_REGISTRY  path or URL of the registry index (default: " +
  `${DEFAULT_REGISTRY_URL}).\n` +
  "                  Values without '://' (or with file://) are read from disk.\n\n" +
  "Examples:\n" +
  "  jaiph install jaiphlang\n" +
  "  jaiph install mylib@v1.2\n" +
  "  jaiph install https://github.com/you/queue-lib.git@v1.0\n";

export interface InstallSpec {
  name: string;
  url: string;
  version?: string;
  libDir: string;
  expectedCommit?: string;
  /** Optional detached minisign signature over the cloned commit SHA; verified post-clone, fails closed. */
  signature?: string;
}

export interface CloneOutcome {
  spec: InstallSpec;
  ok: boolean;
  message?: string;
}

export type CloneRunner = (spec: InstallSpec) => Promise<CloneOutcome>;

export interface RunInstallOptions {
  cwd?: string;
  cloneRunner?: CloneRunner;
  concurrency?: number;
  /**
   * Trust anchor for per-library detached signatures. Defaults to the embedded
   * project key. This is set by trusted callers (the CLI, or a test), never
   * derived from the registry entry — an entry cannot supply the key that
   * authenticates its own signature (finding L-5 / ASI-05).
   */
  registryPublicKey?: string;
}

const DEFAULT_CONCURRENCY = 4;

/** Splits a clone URL and optional @ref. Ref after `.../.git@` is recognized for any transport (https, git@, scp). */
export function parseUrlAndVersion(arg: string): { url: string; version?: string } {
  const m = arg.match(/^(.+?\.git)@([A-Za-z0-9._+/-]+)$/);
  if (m) {
    return { url: m[1], version: m[2] };
  }
  const atIdx = arg.lastIndexOf("@");
  // Avoid splitting on @ in protocols like git@github.com:... or user:pass@host/...
  if (atIdx > 0 && !arg.slice(0, atIdx).includes("://") && !arg.slice(0, atIdx).includes(":")) {
    return { url: arg.slice(0, atIdx), version: arg.slice(atIdx + 1) };
  }
  return { url: arg };
}

/**
 * Write the lockfile atomically: serialize to a temp file in the same directory,
 * then rename it over `libs.lock`. `renameSync` replaces the target in place (and,
 * unlike a direct `writeFileSync`, does not follow it when it is a symlink — though
 * a symlinked `libs.lock` is already refused up front by `assertContainedLibsDir`).
 */
function writeLockFile(lockPath: string, lock: LockFile): void {
  const tmpPath = join(dirname(lockPath), `.libs.lock.tmp-${process.pid}`);
  writeFileSync(tmpPath, JSON.stringify(lock, null, 2) + "\n", "utf8");
  renameSync(tmpPath, lockPath);
}

function upsertLockEntry(lock: LockFile, entry: LockEntry): void {
  const idx = lock.libs.findIndex((e) => e.name === entry.name);
  if (idx >= 0) {
    lock.libs[idx] = entry;
  } else {
    lock.libs.push(entry);
  }
}

function specToLockEntry(spec: InstallSpec, commit?: string): LockEntry {
  return {
    name: spec.name,
    url: spec.url,
    ...(spec.version ? { version: spec.version } : {}),
    ...(commit ? { commit } : {}),
    ...(spec.signature ? { signature: spec.signature } : {}),
  };
}

/** True if `dir` contains at least one `*.jh` file (recursive, skipping `.git`). */
function hasJhFileRecursive(dir: string): boolean {
  const stack: string[] = [dir];
  while (stack.length > 0) {
    const d = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === ".git") continue;
      if (ent.isDirectory()) {
        stack.push(join(d, ent.name));
      } else if (ent.isFile() && ent.name.endsWith(".jh")) {
        return true;
      }
    }
  }
  return false;
}

/** Returns the 40-char HEAD SHA of `libDir`, or undefined when git is unavailable or there is no `.git`. */
function revParseHead(libDir: string): string | undefined {
  try {
    const out = execFileSync("git", ["-C", libDir, "rev-parse", "HEAD"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const sha = out.toString().trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

interface PostCloneResult {
  ok: boolean;
  commit?: string;
  message?: string;
}

/**
 * Post-clone hygiene: assert the tree contains at least one `.jh` module,
 * capture the HEAD SHA, strip `.git` so the installed lib is plain files,
 * and (when a locked commit was passed in via `spec.expectedCommit`) fail
 * if the cloned commit differs from the recorded one. On any failure the
 * lib directory is removed so callers never write a lock entry for it.
 */
function postCloneHygiene(spec: InstallSpec, registryPublicKey: string): PostCloneResult {
  if (!hasJhFileRecursive(spec.libDir)) {
    rmSync(spec.libDir, { recursive: true, force: true });
    return {
      ok: false,
      message: `lib "${spec.name}" contains no .jh modules — not a jaiph library?`,
    };
  }
  const gitDir = join(spec.libDir, ".git");
  let commit: string | undefined;
  if (existsSync(gitDir)) {
    commit = revParseHead(spec.libDir);
    rmSync(gitDir, { recursive: true, force: true });
  }
  if (spec.expectedCommit && !commit) {
    rmSync(spec.libDir, { recursive: true, force: true });
    return {
      ok: false,
      message:
        `lib "${spec.name}" is pinned to ${spec.expectedCommit} but the cloned commit could not be read — ` +
        `the clone has no readable git HEAD, so the pin cannot be verified`,
    };
  }
  if (spec.expectedCommit && commit && commit !== spec.expectedCommit) {
    const versionLabel = spec.version ?? "<ref>";
    rmSync(spec.libDir, { recursive: true, force: true });
    return {
      ok: false,
      message:
        `lib "${spec.name}" commit mismatch: locked ${spec.expectedCommit}, cloned ${commit} — ` +
        `the ref may have moved; re-run \`jaiph install ${spec.name}@${versionLabel}\` ` +
        `explicitly to accept the new commit`,
    };
  }
  if (spec.signature) {
    // Verify only against the trusted registry key, never a key supplied by the
    // same entry — a self-supplied key attests nothing (finding L-5 / ASI-05).
    if (!commit || !verifyMinisign(Buffer.from(commit, "utf8"), spec.signature, registryPublicKey)) {
      rmSync(spec.libDir, { recursive: true, force: true });
      return {
        ok: false,
        message: `lib "${spec.name}" signature verification failed for commit ${commit ?? "<unknown>"}`,
      };
    }
  }
  return { ok: true, commit };
}

/**
 * Build the `git clone` argv. A `--` separator precedes the positional `<url>`
 * and `<libDir>` so git never reads a url that starts with `-` as an option
 * (leading-dash values are already rejected up front by `assertSafeRemote`).
 */
export function buildGitCloneArgs(spec: InstallSpec): string[] {
  const args = ["clone", "--depth", "1"];
  if (spec.version) {
    args.push("--branch", spec.version);
  }
  args.push("--", spec.url, spec.libDir);
  return args;
}

/** Default clone runner: `git clone --depth 1 [--branch <ref>] -- <url> <libDir>` via spawn. */
function gitCloneRunner(spec: InstallSpec): Promise<CloneOutcome> {
  return new Promise((done) => {
    const child = spawn("git", buildGitCloneArgs(spec), { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      done({ spec, ok: false, message: err.message });
    });
    child.on("close", (code) => {
      if (code === 0) {
        done({ spec, ok: true });
      } else {
        const tail = stderr.trim().split(/\r?\n/).filter(Boolean).pop();
        done({ spec, ok: false, message: tail ?? `git clone exited with code ${code}` });
      }
    });
  });
}

async function runWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]!);
    }
  };
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Map raw arg strings to install specs. Args that look like bare registry
 * names (no `/`, no `:`) are resolved through the registry — loaded at most
 * once, only when at least one bare-name arg is present. Everything else is
 * treated as a git clone URL with optional `@version`, matching prior behavior.
 *
 * A registry entry with no pinned `commit` is refused (supply-chain integrity
 * gate: without a pin, `git clone` runs whatever the mutable ref HEAD points at).
 * `allowUnpinned` downgrades that refusal to a stderr warning so an operator can
 * opt into an unpinned third-party entry deliberately.
 */
async function resolveInstallSpecs(
  args: string[],
  libsDir: string,
  allowUnpinned: boolean,
): Promise<InstallSpec[]> {
  const hasName = args.some(isRegistryNameArg);
  let index: RegistryIndex | undefined;
  let source: string | undefined;
  if (hasName) {
    source = registrySource();
    index = await loadRegistryIndex(source);
  }
  const specs: InstallSpec[] = [];
  for (const arg of args) {
    if (isRegistryNameArg(arg)) {
      const { name, version } = parseNameArg(arg);
      const entry = index!.libs[name];
      if (!entry) {
        throw new Error(`lib "${name}" not found in registry ${source}`);
      }
      if (!entry.commit) {
        if (!allowUnpinned) {
          throw new Error(
            `lib "${name}" has no pinned commit in registry ${source} — refusing to install an ` +
              `unpinned registry entry (its ref could move to arbitrary code); re-run with ` +
              `--allow-unpinned to override`,
          );
        }
        process.stderr.write(
          `warning: installing "${name}" from registry ${source} without a pinned commit (--allow-unpinned)\n`,
        );
      }
      const libDir = buildLibDir(name, libsDir, "lib");
      assertSafeRemote(entry.url, version, name);
      specs.push({
        name,
        url: entry.url,
        version,
        libDir,
        expectedCommit: entry.commit,
        signature: entry.signature,
      });
    } else {
      const { url, version } = parseUrlAndVersion(arg);
      const name = deriveLibName(url);
      assertSafeRemote(url, version, name);
      const libDir = buildLibDir(name, libsDir, "lib");
      specs.push({ name, url, version, libDir });
    }
  }
  return specs;
}

export async function runInstall(rest: string[], opts: RunInstallOptions = {}): Promise<number> {
  if (hasHelpFlag(rest)) {
    process.stdout.write(INSTALL_USAGE);
    return 0;
  }
  const palette = colorPalette();
  const force = rest.includes("--force");
  const allowUnpinned = rest.includes("--allow-unpinned");
  const args = rest.filter((a) => a !== "--force" && a !== "--allow-unpinned");
  const cwd = opts.cwd ?? process.cwd();
  const workspaceRoot = detectWorkspaceRoot(cwd);
  const libsDir = join(workspaceRoot, ".jaiph", "libs");
  const lockPath = join(workspaceRoot, ".jaiph", "libs.lock");
  const cloneRunner = opts.cloneRunner ?? gitCloneRunner;
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const registryPublicKey = opts.registryPublicKey ?? EMBEDDED_REGISTRY_PUBKEY;

  // Refuse a symlinked .jaiph / .jaiph/libs / libs.lock before touching the
  // filesystem, so a crafted link can never clone, delete, or write outside the
  // checkout. Runs before the mkdir below, so a rejected workspace touches nothing.
  try {
    assertContainedLibsDir(workspaceRoot, libsDir, lockPath);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  mkdirSync(libsDir, { recursive: true });

  const isRestoreFromLock = args.length === 0;
  let lock: LockFile = { libs: [] };
  let specs: InstallSpec[] = [];
  // Restore-only: lock entries refused before any clone (no pinned commit). Reported
  // as failed outcomes so the run exits non-zero without ever cloning a mutable ref.
  const restoreRejections: CloneOutcome[] = [];

  try {
    if (isRestoreFromLock) {
      lock = readLockFile(lockPath);
      if (lock.libs.length === 0) {
        process.stdout.write("No libs in lockfile.\n");
        return 0;
      }
      process.stdout.write(`\nRestoring ${lock.libs.length} lib(s) from lockfile\n\n`);
      for (const e of lock.libs) {
        // Validate the name and remote before building a spec, so a crafted lock
        // entry can never remove or clone into a path outside .jaiph/libs/.
        const libDir = buildLibDir(e.name, libsDir, "lock entry");
        assertSafeRemote(e.url, e.version, e.name);
        const spec: InstallSpec = {
          name: e.name,
          url: e.url,
          version: e.version,
          libDir,
          expectedCommit: e.commit,
          signature: e.signature,
        };
        if (!e.commit) {
          // Without a pinned commit, a restore would clone whatever the mutable ref
          // now points at. Refuse before cloning so no unverified tree ever lands.
          restoreRejections.push({
            spec,
            ok: false,
            message:
              `lib "${e.name}" has no pinned commit in ${lockPath} — refusing to restore an ` +
              `unpinned lock entry (its ref could move to arbitrary code); re-run ` +
              `\`jaiph install ${e.name}\` to re-pin it`,
          });
          continue;
        }
        specs.push(spec);
      }
    } else {
      process.stdout.write("\n");
      lock = readLockFile(lockPath);
      specs = await resolveInstallSpecs(args, libsDir, allowUnpinned);
    }
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  // Plan phase: skip warm-path libs without invoking the cloner; queue the rest.
  const skipped: InstallSpec[] = [];
  const jobs: InstallSpec[] = [];
  for (const spec of specs) {
    if (existsSync(spec.libDir)) {
      if (force) {
        rmSync(spec.libDir, { recursive: true, force: true });
        jobs.push(spec);
      } else {
        process.stdout.write(`${palette.dim}▸ ${spec.name} already exists, skipping (use --force to re-clone)${palette.reset}\n`);
        skipped.push(spec);
      }
    } else {
      jobs.push(spec);
    }
  }

  const commits = new Map<string, string>();
  const wrappedRunner: CloneRunner = async (spec) => {
    const out = await cloneRunner(spec);
    if (!out.ok) return out;
    const post = postCloneHygiene(spec, registryPublicKey);
    if (!post.ok) {
      return { spec, ok: false, message: post.message };
    }
    if (post.commit) commits.set(spec.name, post.commit);
    return out;
  };
  const cloneOutcomes = await runWithConcurrency(jobs, concurrency, wrappedRunner);
  const outcomes = [...restoreRejections, ...cloneOutcomes];

  let allOk = true;
  for (const outcome of outcomes) {
    if (outcome.ok) {
      const v = outcome.spec.version ? ` @ ${outcome.spec.version}` : "";
      process.stdout.write(`${palette.green}✓ Installed ${outcome.spec.name}${v}${palette.reset}\n`);
    } else {
      allOk = false;
      process.stderr.write(`Failed to install ${outcome.spec.name}: ${outcome.message ?? "unknown error"}\n`);
    }
  }

  if (!isRestoreFromLock) {
    for (const spec of skipped) {
      const existing = lock.libs.find((e) => e.name === spec.name);
      if (existing) {
        // A skipped lib keeps its existing lock entry byte-for-byte. Rewriting it —
        // e.g. `install name@v2` adopting the new version while keeping the old
        // commit — would make a later clean restore fail with a commit mismatch.
        continue;
      }
      upsertLockEntry(lock, specToLockEntry(spec));
    }
    for (const outcome of outcomes) {
      if (outcome.ok) {
        upsertLockEntry(lock, specToLockEntry(outcome.spec, commits.get(outcome.spec.name)));
      }
    }
    writeLockFile(lockPath, lock);
  }

  process.stdout.write("\n");
  return allOk ? 0 : 1;
}
