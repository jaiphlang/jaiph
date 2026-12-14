import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parsejaiph } from "../../parser";
import { resolveImportPath } from "../../transpiler";
import { jaiphModule } from "../../types";
import { JAIPH_SKILL_MD_BASE64, decodeEmbeddedAsset } from "../../runtime";

/**
 * When TMPDIR (or other tooling) places temp projects under `<repo>/.jaiph/tmp/...`,
 * walking up to the outer repo would treat the whole monorepo as the Jaiph workspace.
 * Skip markers for ancestors whose `.jaiph/tmp` contains `startDir`.
 */
function startDirIsUnderAncestorJaiphTmp(absStartDir: string, candidateRoot: string): boolean {
  const start = resolve(absStartDir);
  const candidate = resolve(candidateRoot);
  const repoScopedJaiphTmp = resolve(join(candidate, ".jaiph", "tmp"));
  if (start === repoScopedJaiphTmp || start.startsWith(repoScopedJaiphTmp + sep)) {
    return true;
  }
  // Also guard against selecting the `.jaiph` directory itself as workspace root
  // when the start dir is under `<repo>/.jaiph/tmp/...`.
  const candidateParts = candidate.split(sep).filter(Boolean);
  const candidateBasename = candidateParts.length > 0 ? candidateParts[candidateParts.length - 1]! : "";
  if (candidateBasename === ".jaiph") {
    const directJaiphTmp = resolve(join(candidate, "tmp"));
    if (start === directJaiphTmp || start.startsWith(directJaiphTmp + sep)) {
      return true;
    }
  }
  return false;
}

/**
 * `/tmp` (and similar) often contains stray `.git` / `.jaiph` markers. Treating that directory as the
 * workspace makes script preparation walk the entire temp tree and pick up unrelated `.jh` files.
 */
function skipWorkspaceMarkerOnSharedTmpRoot(candidateRoot: string, absStartDir: string): boolean {
  // macOS often uses `/private/tmp` as the canonical path while `/tmp` is a symlink; `dirname` walks
  // yield `/private/tmp`, which must be treated like `/tmp` so we never use the whole shared temp tree
  // as the Jaiph workspace when a stray `.git` / `.jaiph` exists there.
  const sharedRoots = [resolve("/tmp"), resolve("/private/tmp"), resolve("/var/tmp")];
  const c = resolve(candidateRoot);
  const s = resolve(absStartDir);
  if (!sharedRoots.includes(c)) {
    return false;
  }
  if (s === c) {
    return false;
  }
  const prefix = c.endsWith(sep) ? c : c + sep;
  return s.startsWith(prefix);
}

/**
 * macOS `TMPDIR` is `…/var/folders/…/T/<session>/…`. Stray `.jaiph` / `.git` on `T` or the session
 * directory would steal nested temp projects (tests, tooling). Skip markers on strict ancestors of
 * `absStartDir` inside that tree so the leaf directory wins as workspace.
 */
function skipStrayWorkspaceMarkerUnderMacOsTempTree(candidateRoot: string, absStartDir: string): boolean {
  const c = resolve(candidateRoot);
  const s = resolve(absStartDir);
  if (s === c) {
    return false;
  }
  const normS = s.replace(/^\/private/, "");
  if (!/\/var\/folders\/[^/]+\/[^/]+\/T\//.test(normS)) {
    return false;
  }
  const prefix = c.endsWith(sep) ? c : c + sep;
  return s.startsWith(prefix);
}

/** True when `pathArg` resolves to an existing filesystem entry (file-shorthand routing). */
export function pathExists(pathArg: string): boolean {
  return existsSync(resolve(pathArg));
}

/**
 * Ownership lookup seam for workspace detection. Kept behind an interface so
 * tests can simulate another user's uid without needing root. The default
 * implementation reads the real effective uid and `stat().uid`.
 */
export interface WorkspaceOwnershipSeam {
  /** Effective uid of the running process, or `undefined` where ownership is not meaningful (win32). */
  euid(): number | undefined;
  /** Owner uid of the filesystem entry at `path`, or `undefined` when it cannot be read. */
  ownerUid(path: string): number | undefined;
}

export const defaultOwnershipSeam: WorkspaceOwnershipSeam = {
  euid: () => (typeof process.geteuid === "function" ? process.geteuid() : undefined),
  ownerUid: (path) => {
    try {
      return statSync(path).uid;
    } catch {
      return undefined;
    }
  },
};

/** A Windows drive root such as `C:\` or `C:/` (never auto-selected as the workspace on win32). */
export function isWindowsDriveRoot(path: string): boolean {
  return /^[A-Za-z]:[\\/]?$/.test(path);
}

/**
 * A strict ancestor is trusted only when the directory and each workspace
 * marker it holds (`.jaiph`, `.git`) are owned by the current effective user
 * or by root (uid 0). On a multi-user host this stops another unprivileged
 * user — who can create an entry in a shared ancestor such as `/Users/Shared`,
 * `/dev/shm`, or a group-writable projects root — from planting a marker that
 * would silently become the operator's workspace. Where ownership is not
 * meaningful (win32: no euid) every owner check is skipped.
 */
function ancestorOwnedByUserOrRoot(current: string, seam: WorkspaceOwnershipSeam): boolean {
  const euid = seam.euid();
  if (euid === undefined) {
    return true;
  }
  const trusted = (uid: number | undefined): boolean => uid !== undefined && (uid === euid || uid === 0);
  if (!trusted(seam.ownerUid(current))) {
    return false;
  }
  for (const marker of [".jaiph", ".git"]) {
    const markerPath = join(current, marker);
    if (existsSync(markerPath) && !trusted(seam.ownerUid(markerPath))) {
      return false;
    }
  }
  return true;
}

export function detectWorkspaceRoot(
  startDir: string,
  seam: WorkspaceOwnershipSeam = defaultOwnershipSeam,
): string {
  const fallback = resolve(startDir);
  if (basename(fallback) === ".jaiph") {
    const parent = dirname(fallback);
    if (parent !== fallback) {
      return detectWorkspaceRoot(parent, seam);
    }
  }
  const isWin32 = process.platform === "win32";
  let current = fallback;
  let insideAncestorJaiphTmp = false;
  let noticePrinted = false;
  while (true) {
    if (existsSync(join(current, ".jaiph")) || existsSync(join(current, ".git"))) {
      if (startDirIsUnderAncestorJaiphTmp(fallback, current)) {
        insideAncestorJaiphTmp = true;
      }
      const isStrictAncestor = current !== fallback;
      // win32 has no meaningful owner, so the ownership gate below never fires;
      // instead refuse to auto-select a drive root as the workspace there.
      const win32DriveRootSkip = isWin32 && isStrictAncestor && isWindowsDriveRoot(current);
      if (
        !insideAncestorJaiphTmp &&
        !skipWorkspaceMarkerOnSharedTmpRoot(current, fallback) &&
        !skipStrayWorkspaceMarkerUnderMacOsTempTree(current, fallback) &&
        !win32DriveRootSkip
      ) {
        // The start directory itself is always acceptable, whoever owns it.
        // A strict ancestor must be owned by the current user or root, so a
        // marker another user planted in a shared ancestor is skipped.
        if (isStrictAncestor && !ancestorOwnedByUserOrRoot(current, seam)) {
          if (!noticePrinted) {
            process.stderr.write(
              `jaiph: ignoring workspace marker in ${current} — it is not owned by you or root; ` +
                `pass --workspace ${current} to select it explicitly\n`,
            );
            noticePrinted = true;
          }
        } else {
          return current;
        }
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return fallback;
    }
    current = parent;
  }
}

/**
 * Disk location of the skill markdown: `JAIPH_SKILL_PATH`, then the install
 * tree. The current directory is never consulted: a cloned repository must not
 * be able to supply the text `jaiph init` writes as `.jaiph/SKILL.md`.
 */
export function resolveInstalledSkillPath(): string | undefined {
  if (process.env.JAIPH_SKILL_PATH && existsSync(process.env.JAIPH_SKILL_PATH)) {
    return process.env.JAIPH_SKILL_PATH;
  }
  const candidates = [
    join(__dirname, "..", "..", "..", "jaiph-skill.md"),
    join(__dirname, "..", "..", "..", "..", "docs", "jaiph-skill.md"),
  ];
  return candidates.find((path) => existsSync(path));
}

/**
 * Resolve the SKILL.md body that `jaiph init` should write.
 *
 * Disk lookup wins (so a contributor overriding `JAIPH_SKILL_PATH` or running
 * the CLI built from a checkout still gets the live source), and the embedded copy is the
 * fallback for the bun-compiled standalone binary, which has no sibling files.
 */
export function loadInstalledSkillContent(): string {
  const path = resolveInstalledSkillPath();
  if (path) return readFileSync(path, "utf8");
  return decodeEmbeddedAsset(JAIPH_SKILL_MD_BASE64);
}

export function loadImportedModules(mainMod: jaiphModule, workspaceRoot?: string): Map<string, jaiphModule> {
  const map = new Map<string, jaiphModule>();
  for (const imp of mainMod.imports) {
    const resolved = resolveImportPath(mainMod.filePath, imp.path, workspaceRoot);
    if (existsSync(resolved)) {
      map.set(imp.alias, parsejaiph(readFileSync(resolved, "utf8"), resolved));
    }
  }
  return map;
}
