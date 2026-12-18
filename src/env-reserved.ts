// Reserved environment-key policy shared by the two user-facing ways to name
// env vars for a run: the operator grant `--env` flag (`src/cli/shared/usage.ts`)
// and the `use` clause on script declarations (`src/parse/scripts.ts`).
// One list, one predicate — both surfaces must reject the same keys. The
// `use` / `env { }` clause key helpers live here too, so the parser, the
// validator, the CLI pre-flight and the runtime read one definition.

import type { EnvEntry, EnvRef } from "./types";

/** `KEY` must be a POSIX-shell-style environment variable name. */
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Keys `--env` and `use` refuse to name:
 *  - runtime-managed keys that `resolveRuntimeEnv` computes;
 *  - the `--env` grant hand-off itself (`JAIPH_ENV_GRANT`) and the off-process
 *    grant-file pointer the runner reads it through (`JAIPH_ENV_GRANT_FILE`);
 *  - the operator opt-in that trusts the workspace's project-local
 *    `.jaiph/hooks.json`;
 *  - the audit-chain HMAC key and journal path, which stay with the
 *    runner and must not be injectable via `use` after the prompt scrub.
 */
export const RESERVED_ENV_KEYS = new Set<string>([
  "JAIPH_WORKSPACE",
  "JAIPH_RUNS_DIR",
  "JAIPH_RUN_ID",
  "JAIPH_SCRIPTS",
  "JAIPH_MODULE_GRAPH_FILE",
  "JAIPH_SOURCE_ABS",
  "JAIPH_ENV_GRANT",
  "JAIPH_ENV_GRANT_FILE",
  "JAIPH_AGENT_TRUSTED_WORKSPACE",
  "JAIPH_TRUST_PROJECT_HOOKS",
  "JAIPH_CHAIN_KEY",
  "JAIPH_RUN_SUMMARY_FILE",
]);

/** True if `--env` / `use` must reject `key` (`E_ENV_RESERVED`). */
export function isReservedEnvKey(key: string): boolean {
  return RESERVED_ENV_KEYS.has(key);
}

/** A declaration that may carry a flat `use` list and / or an `env { … }` clause. */
export interface EnvClauseDecl {
  use?: string[];
  env?: EnvEntry[];
}

/** Every `EnvRef` an entry's value reads (none for a bare pass-through). */
export function envEntryRefs(entry: EnvEntry): EnvRef[] {
  const v = entry.value;
  if (!v) return [];
  if ("ref" in v) return [v.ref];
  return v.parts.filter((p): p is EnvRef => typeof p !== "string");
}

/**
 * Keys the child sees verbatim from the grant: the flat `use` keys plus every
 * bare `env { KEY }` entry.
 */
export function envPassKeys(decl: EnvClauseDecl): string[] {
  return [...(decl.use ?? []), ...(decl.env ?? []).filter((e) => !e.value).map((e) => e.name)];
}

/**
 * Every grant key a declaration requests (what `--env` must supply): the
 * pass-through keys plus each `host.KEY` / `${host.KEY}` read in a binding.
 * Deduplicated, in source order.
 */
export function envGrantKeys(decl: EnvClauseDecl): string[] {
  const keys = envPassKeys(decl);
  for (const entry of decl.env ?? []) {
    for (const ref of envEntryRefs(entry)) if ("host" in ref) keys.push(ref.host);
  }
  return [...new Set(keys)];
}
