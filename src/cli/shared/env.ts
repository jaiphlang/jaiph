import { basename, resolve } from "node:path";
import type { JaiphConfig } from "../../config";
import {
  buildRunnerBaseEnv,
  isRunnerEnvAllowed,
  writeEnvGrantFile,
  ENV_GRANT_FILE_ENV,
  writeChainKeyFile,
  CHAIN_KEY_FILE_ENV,
  CHAIN_KEY_ENV,
  CONFIG_ENV_TABLE,
  readMetaPath,
} from "../../runtime";

// `--env` spec resolution (`resolveEnvPairs`) lives beside `EnvSpec` in
// `../shared/usage.ts` — the shared flag surface for run, serve, mcp, and test.

// JAIPH_AGENT_MODEL is intentionally absent: `agent.model` is prompt-scoped and
// never maps into `applyMetadataScope`, so nothing reads a `JAIPH_AGENT_MODEL_LOCKED`
// flag — writing it would be dead. The run-wide override is still honoured below.
const LOCKED_ENV_KEYS = [
  "JAIPH_AGENT_COMMAND",
  "JAIPH_AGENT_BACKEND",
  "JAIPH_AGENT_TRUSTED_WORKSPACE",
  "JAIPH_AGENT_CURSOR_FLAGS",
  "JAIPH_AGENT_CLAUDE_FLAGS",
  "JAIPH_RUNS_DIR",
  "JAIPH_DEBUG",
] as const;

/**
 * Build the runtime environment for a workflow process.
 * Starts from an allowlist of the host env (`buildRunnerBaseEnv`, not a copy of
 * `process.env`), layers config-derived values, sets lock flags, and cleans
 * transient keys. Ungranted host secrets never ride on the runner env; `--env`
 * grant values are applied off-process by `applyEnvGrant`.
 */
export function resolveRuntimeEnv(
  effectiveConfig: JaiphConfig,
  workspaceRoot: string,
  inputAbs: string,
): Record<string, string | undefined> {
  const env = { ...buildRunnerBaseEnv(process.env), JAIPH_WORKSPACE: workspaceRoot } as Record<string, string | undefined>;

  // Mark env-provided keys as locked so the runtime doesn't override them.
  for (const key of LOCKED_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[`${key}_LOCKED`] = "1";
    }
  }

  // Apply config defaults where env is not already set, driven by the shared
  // CONFIG_ENV_TABLE (one source of truth with the runtime's applyMetadataScope).
  // The plain string keys set their config value verbatim; JAIPH_AGENT_TRUSTED_WORKSPACE
  // and JAIPH_DEBUG have bespoke rules handled right after.
  for (const m of CONFIG_ENV_TABLE) {
    if (m.envKey === "JAIPH_AGENT_TRUSTED_WORKSPACE" || m.envKey === "JAIPH_DEBUG") continue;
    if (env[m.envKey] !== undefined) continue;
    const value = readMetaPath(effectiveConfig, m.metaPath);
    if (typeof value === "string" && value) env[m.envKey] = value;
  }
  // trusted_workspace resolves a relative config value against the workspace root
  // and, unlike the plain keys, always defaults to the workspace root when unset.
  if (env.JAIPH_AGENT_TRUSTED_WORKSPACE === undefined) {
    env.JAIPH_AGENT_TRUSTED_WORKSPACE = effectiveConfig.agent?.trustedWorkspace
      ? resolve(workspaceRoot, effectiveConfig.agent.trustedWorkspace)
      : workspaceRoot;
  }
  // debug maps the boolean `true` to the literal "true"; false/unset leaves it alone.
  if (env.JAIPH_DEBUG === undefined && effectiveConfig.run?.debug === true) {
    env.JAIPH_DEBUG = "true";
  }
  // agent.model is prompt-scoped and no longer maps into JAIPH_AGENT_MODEL, which
  // stays a shell-only run-wide override. Keep it defined (empty) so scripts that
  // read $JAIPH_AGENT_MODEL under `set -u` see an empty value instead of tripping
  // "unbound variable".
  if (env.JAIPH_AGENT_MODEL === undefined) {
    env.JAIPH_AGENT_MODEL = "";
  }
  env.JAIPH_SOURCE_FILE = basename(inputAbs);

  // Clean transient keys that must not leak across runs.
  delete env.JAIPH_RUN_DIR;
  delete env.JAIPH_ARTIFACTS_DIR;
  delete env.JAIPH_RUN_SUMMARY_FILE;
  // A parent shell may export JAIPH_SCRIPTS for its own module (e.g. a nested
  // `jaiph run` under `npm test`). Each run builds its own scripts dir, set by
  // the host launcher; clear any inherited value so it can't shadow it.
  delete env.JAIPH_SCRIPTS;
  // Same for the serialized module graph: each run must load/build the graph for its own entry file.
  // Inherited JAIPH_MODULE_GRAPH_FILE (e.g. from `npm test` after a prior jaiph run) would make
  // `jaiph run --raw` execute the wrong workflows.
  delete env.JAIPH_MODULE_GRAPH_FILE;
  // Per-run audit-chain key and its off-process pointer are generated per run and
  // handed to the leader out of band (`applyChainKeyFile`). An inherited value
  // from a parent shell must never be reused or ride on the runner env.
  delete env[CHAIN_KEY_ENV];
  delete env[CHAIN_KEY_FILE_ENV];

  return env;
}

/**
 * Apply the `--env` grant to a runner env. The grant *names* go on
 * `JAIPH_ENV_GRANT` (always, so a stale inherited grant never leaks — set even
 * when empty), and every granted value is written to a private tmpdir grant
 * file (outside the workspace and the run dir) that the detached leader reads
 * into its in-memory grant map — the only source of granted values.
 *
 * A granted key lands on the runner process env **only** when it is
 * runner-allowlisted (`isRunnerEnvAllowed`: process basics, `JAIPH_*` control
 * keys, backend credentials) — those are runner configuration a host-set value
 * would also carry, not a granted secret. Everything else (a `GITHUB_TOKEN` and
 * friends) stays off the runner env entirely; an `env` subprocess reaches it only
 * through the off-process grant map. So `jaiph run --env GITHUB_TOKEN` never puts
 * `GITHUB_TOKEN` on the workflow-leader process environment.
 *
 * Returns the grant file path so the caller can remove its dir after the run
 * (the leader also removes it on read).
 */
export function applyEnvGrant(
  runtimeEnv: Record<string, string | undefined>,
  extraEnv: Record<string, string>,
): { grantFile: string | undefined } {
  runtimeEnv.JAIPH_ENV_GRANT = Object.keys(extraEnv).join(",");
  for (const [key, value] of Object.entries(extraEnv)) {
    // Non-allowlisted secrets must never sit on the runner env, even if an
    // inherited value happened to be there; allowlisted config keys may.
    if (isRunnerEnvAllowed(key)) runtimeEnv[key] = value;
    else delete runtimeEnv[key];
  }
  if (Object.keys(extraEnv).length === 0) {
    delete runtimeEnv[ENV_GRANT_FILE_ENV];
    return { grantFile: undefined };
  }
  const grantFile = writeEnvGrantFile(extraEnv);
  runtimeEnv[ENV_GRANT_FILE_ENV] = grantFile;
  return { grantFile };
}

/**
 * Hand the per-run audit-chain key to the detached leader out of band. Mirrors
 * `applyEnvGrant`: the key is written to a private tmpdir file and only the file
 * *path* is placed on the runner env (`CHAIN_KEY_FILE_ENV`) — never the key
 * itself, which would otherwise sit on the leader's exec-time environment where
 * a same-user script child could read it (`ps eww -p $PPID` / `/proc`). The
 * leader reads the key into memory and removes the file at startup; the caller
 * removes the returned file's dir after the run as a backstop.
 */
export function applyChainKeyFile(
  runtimeEnv: Record<string, string | undefined>,
  chainKey: string,
): string {
  const chainKeyFile = writeChainKeyFile(chainKey);
  runtimeEnv[CHAIN_KEY_FILE_ENV] = chainKeyFile;
  return chainKeyFile;
}
