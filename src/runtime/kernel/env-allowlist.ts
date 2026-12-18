// Fail-closed environment allowlists for the two subprocess boundaries:
// prompt backend subprocesses (`runBackend` in ./prompt.ts, via
// `scrubPromptEnv`) and script subprocesses (`NodeWorkflowRuntime`, via
// `buildScriptEnv`). Both start from nothing and forward only what is listed;
// a script additionally receives what its `use` / `env { }` clause sets
// (`buildClauseEnv`): granted host keys, intersected with the operator's
// `--env` grant (`JAIPH_ENV_GRANT`), and evaluated bindings.
import { CHAIN_KEY_ENV } from "./emit";
import { envPassKeys, type EnvClauseDecl } from "../../env-reserved";
import type { EnvRef } from "../../types";

/** Agent backends the runtime can execute prompts against. */
export type AgentBackend = "cursor" | "claude" | "codex";

/**
 * The backend a prompt uses when neither `agent.backend` nor
 * `JAIPH_AGENT_BACKEND` names one: `claude`, or `cursor` when a custom agent
 * command is set, because `agent.command` only drives the cursor backend.
 */
export function defaultAgentBackend(agentCommand?: string): AgentBackend {
  return agentCommand ? "cursor" : "claude";
}

/**
 * Enumerated credential keys forwarded to an agent per backend.
 * Only the keys for the run's resolved backends cross the boundary — the rest
 * of the `ANTHROPIC_*` / `CLAUDE_*` / `CURSOR_*` / `OPENAI_*` families stay
 * with the workflow process. Anything else reaches a script only through its
 * `use` clause plus the `--env` grant. Must stay in sync with the credential
 * pre-flight (`src/cli/shared/preflight-credentials.ts`) and docs/env-vars.md.
 */
export const BACKEND_CREDENTIAL_KEYS: Record<AgentBackend, readonly string[]> = {
  cursor: ["CURSOR_API_KEY"],
  claude: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
  codex: ["OPENAI_API_KEY"],
};

/**
 * Every backend's credential keys, flattened. The runner (workflow-leader)
 * process must hold all of them — the resolved backend is a per-prompt runtime
 * decision — so `scrubPromptEnv` can forward the matching subset to each
 * prompt's agent. Ungranted host secrets are never in this set.
 */
export const ALL_BACKEND_CREDENTIAL_KEYS: readonly string[] = Object.values(
  BACKEND_CREDENTIAL_KEYS,
).flat();

/**
 * Environment variable prefixes forwarded to a prompt agent. Only `JAIPH_*`
 * run-control keys are prefix-forwarded. Agent credentials are NOT
 * prefix-forwarded: only the enumerated per-backend keys in
 * `BACKEND_CREDENTIAL_KEYS` cross, and only for this prompt's backend.
 * Everything else is dropped — fail-closed by design.
 */
export const ENV_ALLOW_PREFIXES = ["JAIPH_"] as const;

/**
 * Host-only `jaiph serve` server keys (bearer token, OIDC config, run limits)
 * excluded from the allowlist. They start with `JAIPH_` but a prompt agent
 * never consumes them, and `JAIPH_SERVE_TOKEN` is the single-operator secret
 * authorising the whole HTTP API (`src/cli/commands/serve.ts`).
 * Forwarding it would let a workflow read the operator token and authenticate
 * back to the server, so the entire family stays out of agent subprocesses.
 */
export const ENV_ALLOW_EXCLUDE_SERVE_PREFIX = "JAIPH_SERVE_";

/** JAIPH_ prefixes carved out of the forwarding allowlist. */
export const ENV_ALLOW_EXCLUDE_PREFIXES = [ENV_ALLOW_EXCLUDE_SERVE_PREFIX] as const;

/**
 * Returns true if `key` may be forwarded to a prompt agent for a run that
 * resolved to `backends`. `JAIPH_*` run-control keys pass regardless of
 * backend (minus the exclusions); credential keys pass only when one of the
 * given backends needs them (`BACKEND_CREDENTIAL_KEYS`). An empty `backends`
 * forwards no credentials — fail-closed.
 */
export function isEnvAllowed(key: string, backends: readonly AgentBackend[]): boolean {
  if (ENV_ALLOW_EXCLUDE_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
  if (ENV_ALLOW_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  // Guard the lookup: `backends` may carry an unrecognized JAIPH_AGENT_BACKEND
  // value at runtime, which forwards nothing rather than throwing.
  return backends.some((backend) => BACKEND_CREDENTIAL_KEYS[backend]?.includes(key) ?? false);
}

/**
 * Non-secret base environment a prompt agent subprocess still needs after the
 * credential scrub: process basics, locale, TLS trust / proxy settings, and
 * the Claude CLI config dir. Exact names, matched case-insensitively —
 * Windows env keys are case-insensitive and commonly arrive as e.g. `Path`.
 */
export const PROMPT_BASE_ENV_NAMES = new Set<string>([
  // POSIX process basics
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "TMP", "TEMP", "TZ",
  // Locale
  "LANG", "LANGUAGE",
  // TLS trust + proxies (agent CLIs behind restricted networks)
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  // Claude CLI config/session location (user-set or added by prepareClaudeEnv)
  "CLAUDE_CONFIG_DIR",
  // Windows process basics (absent and harmless elsewhere)
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT",
  "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "PROGRAMDATA", "ALLUSERSPROFILE", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
]);

/** Case-insensitive base-env prefixes (locale categories, XDG base dirs). */
export const PROMPT_BASE_ENV_PREFIXES = ["LC_", "XDG_"] as const;

function isPromptBaseEnv(key: string): boolean {
  const upper = key.toUpperCase();
  if (PROMPT_BASE_ENV_NAMES.has(upper)) return true;
  return PROMPT_BASE_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/**
 * True if `key` belongs on the runner (workflow-leader) process environment.
 * The runner env is built from this allowlist, never a copy of the host env, so
 * an ungranted host secret never rides on it — and neither does a `--env` grant
 * VALUE, which is held off-process in the grant map (`env-grant-file.ts`). The
 * allowlist reuses the prompt-base names/prefixes (process mechanics: PATH,
 * HOME, locale, TLS/proxy), the `JAIPH_*` run-control keys (minus the
 * `JAIPH_SERVE_*` server carve-out), and every backend credential key the
 * runner must hold so `scrubPromptEnv` can forward it to a prompt agent.
 */
export function isRunnerEnvAllowed(key: string): boolean {
  if (isPromptBaseEnv(key)) return true;
  if (ENV_ALLOW_EXCLUDE_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
  if (ENV_ALLOW_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  return ALL_BACKEND_CREDENTIAL_KEYS.includes(key);
}

/**
 * Build the runner base env from the host env using `isRunnerEnvAllowed`.
 * Callers layer the run-scoped keys (`JAIPH_WORKSPACE`, the audit-chain key,
 * the `--env` grant *names*, etc.) on top; the grant *values* never appear here.
 */
export function buildRunnerBaseEnv(hostEnv: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(hostEnv)) {
    if (value === undefined) continue;
    if (isRunnerEnvAllowed(key)) out[key] = value;
  }
  return out;
}

/**
 * Build the environment for a prompt agent subprocess: the base environment
 * (`PROMPT_BASE_ENV_NAMES`/`_PREFIXES`) plus whatever the allowlist forwards
 * for this backend (`isEnvAllowed`: `JAIPH_*` control keys and the backend's
 * own credential keys). Everything else — including `--env`-granted secrets
 * like `GITHUB_TOKEN` — is dropped, fail-closed: granted keys are for `use`
 * script steps, never for the model. `backend` is the raw configured value; an
 * unrecognized backend forwards no credentials.
 */
export function scrubPromptEnv(execEnv: NodeJS.ProcessEnv, backend: string): NodeJS.ProcessEnv {
  const backends = [backend as AgentBackend];
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(execEnv)) {
    if (value === undefined) continue;
    // The audit-chain HMAC key is a JAIPH_ control key the runner needs, but
    // it must never reach the agent itself — drop it here regardless.
    if (key === CHAIN_KEY_ENV) continue;
    // Same for the `--env` grant hand-off: the values it names are injected
    // per definition site via `use` / `env { }` (`buildClauseEnv`), never the list.
    if (key === ENV_GRANT_ENV) continue;
    if (isEnvAllowed(key, backends) || isPromptBaseEnv(key)) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * The `--env` grant hand-off: the CLI (`jaiph run` / `serve` / `mcp` / `test`)
 * writes the comma-separated key names it received via `--env KEY[=VALUE]`
 * into this runner-env variable. A script's `use` key is forwarded only when
 * it appears here — presence of the key on the host env alone is not a grant.
 */
export const ENV_GRANT_ENV = "JAIPH_ENV_GRANT";

/** Parse the `--env` grant key set from a runner env (absent/empty → no grant). */
export function parseEnvGrant(env: NodeJS.ProcessEnv): Set<string> {
  const raw = env[ENV_GRANT_ENV] ?? "";
  return new Set(raw.split(",").filter((k) => k.length > 0));
}

/**
 * Runtime contract keys every script subprocess receives — the documented
 * script-facing API surface (docs/env-vars.md), not secrets.
 * `JAIPH_AGENT_BACKEND` is the config-derived (not host-secret) backend name;
 * it is forwarded when scope has it so scripts can observe the effective,
 * config-scoped backend (see the metadata-scope contract tested by e2e 86/87).
 */
export const SCRIPT_CONTRACT_ENV_NAMES = [
  "JAIPH_WORKSPACE",
  "JAIPH_SCRIPTS",
  "JAIPH_RUN_DIR",
  "JAIPH_ARTIFACTS_DIR",
  "JAIPH_AGENT_BACKEND",
  "JAIPH_QUEUE_STATE",
] as const;

/**
 * The child-environment entries a declaration's `use` / `env { }` clause sets,
 * evaluated when that child spawns. A pass-through key (`use KEY`, `env { KEY }`)
 * copies the grant value of `KEY`. A binding `NAME: value` sets `NAME` only:
 * `host.KEY` / `${host.KEY}` read the grant value of `KEY` (an ungranted key
 * leaves a bare `host.KEY` binding unset and reads "" inside a string), and a
 * const path reads through `readPath` (compile-checked to be a scalar const).
 * Values come from `grantValues` (the off-process grant map), never from the
 * runner env or a workflow scope. Undefined when the clause sets nothing.
 */
export function buildClauseEnv(
  decl: EnvClauseDecl | undefined,
  grantKeys: ReadonlySet<string>,
  grantValues: NodeJS.ProcessEnv,
  readPath: (path: string) => string | undefined,
): NodeJS.ProcessEnv | undefined {
  if (!decl) return undefined;
  const grant = (key: string): string | undefined => (grantKeys.has(key) ? grantValues[key] : undefined);
  const read = (ref: EnvRef): string | undefined => ("host" in ref ? grant(ref.host) : readPath(ref.path.join(".")));
  const out: NodeJS.ProcessEnv = {};
  for (const key of envPassKeys(decl)) {
    const value = grant(key);
    if (value !== undefined) out[key] = value;
  }
  for (const entry of decl.env ?? []) {
    const v = entry.value;
    if (!v) continue;
    const value = "ref" in v ? read(v.ref) : v.parts.map((p) => (typeof p === "string" ? p : (read(p) ?? ""))).join("");
    if (value !== undefined) out[entry.name] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Build the sterile environment for a script subprocess (named script,
 * `import script`, inline script, or a free-form def shell line, which has
 * no definition site and therefore never has a clause):
 *  - the prompt base env (process mechanics: PATH, HOME, locale, TLS/proxy);
 *  - the script runtime contract keys (`SCRIPT_CONTRACT_ENV_NAMES`, incl. the
 *    config-scoped `JAIPH_AGENT_BACKEND` when scope has it), plus
 *    `JAIPH_AGENT_MODEL` kept defined (empty when unset) for `set -u` scripts;
 *  - `clauseEnv`, what the script's `use` / `env { }` clause sets
 *    (`buildClauseEnv`), applied last.
 * Nothing else is forwarded — no ambient host env, no agent credentials, and
 * never `JAIPH_CHAIN_KEY` / `JAIPH_RUN_SUMMARY_FILE` / `JAIPH_SERVE_*`.
 */
export function buildScriptEnv(
  scopeEnv: NodeJS.ProcessEnv,
  clauseEnv: NodeJS.ProcessEnv | undefined,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(scopeEnv)) {
    if (value === undefined) continue;
    if (isPromptBaseEnv(key)) out[key] = value;
  }
  for (const key of SCRIPT_CONTRACT_ENV_NAMES) {
    const value = scopeEnv[key];
    if (value !== undefined) out[key] = value;
  }
  out.JAIPH_AGENT_MODEL = scopeEnv.JAIPH_AGENT_MODEL ?? "";
  return { ...out, ...clauseEnv };
}
