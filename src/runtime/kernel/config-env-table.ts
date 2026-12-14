import type { DefMetadata } from "../../types";
import type { ConfigRefReader, JaiphConfig } from "../../config";
import { interpolateDefMetadata } from "../../config";

// The single source of truth for the in-file config key ↔ `JAIPH_*` env-var
// mapping. Two consumers drive off this table:
//  - the runtime's `applyMetadataScope` (below), which merges a module/def's
//    `config { }` into the scoped env the kernel launches steps with, and
//  - the CLI's `resolveRuntimeEnv` (`src/cli/shared/env.ts`, via the runtime's
//    public entry), which seeds the runner env from the effective config.
// Keeping the mapping here means a new config key is added in one place.

export type ConfigEnvMapping = {
  /**
   * Dotted path into the shared agent/run metadata shape that both
   * `DefMetadata` and `JaiphConfig` carry, e.g. `"agent.command"`.
   */
  metaPath: string;
  /** The `JAIPH_*` environment variable this config key maps to. */
  envKey: string;
  /**
   * True when only the entry module may set the key without the matching
   * `${envKey}_IMPORT_UNLOCK` opt-in (the import trust boundary). `false` for
   * keys any imported module may set (currently only `run.debug`).
   */
  entryOnly: boolean;
};

export const CONFIG_ENV_TABLE: ConfigEnvMapping[] = [
  { metaPath: "agent.command", envKey: "JAIPH_AGENT_COMMAND", entryOnly: true },
  { metaPath: "agent.backend", envKey: "JAIPH_AGENT_BACKEND", entryOnly: true },
  { metaPath: "agent.trustedWorkspace", envKey: "JAIPH_AGENT_TRUSTED_WORKSPACE", entryOnly: true },
  { metaPath: "agent.cursorFlags", envKey: "JAIPH_AGENT_CURSOR_FLAGS", entryOnly: true },
  { metaPath: "agent.claudeFlags", envKey: "JAIPH_AGENT_CLAUDE_FLAGS", entryOnly: true },
  { metaPath: "run.logsDir", envKey: "JAIPH_RUNS_DIR", entryOnly: true },
  { metaPath: "run.debug", envKey: "JAIPH_DEBUG", entryOnly: false },
];

/**
 * Read the value at a dotted `metaPath` (`"agent.command"`, `"run.debug"`) from
 * the agent/run metadata shape. Returns the raw `string` / `boolean`, or
 * `undefined` when the group or key is absent (or holds a non-string/boolean
 * like `run.recover_limit`, which is not an env-mapped key).
 */
export function readMetaPath(
  meta: DefMetadata | JaiphConfig | undefined,
  metaPath: string,
): string | boolean | undefined {
  if (!meta) return undefined;
  const dot = metaPath.indexOf(".");
  const group = metaPath.slice(0, dot) as "agent" | "run";
  const key = metaPath.slice(dot + 1);
  const bucket = meta[group] as Record<string, unknown> | undefined;
  const value = bucket?.[key];
  return typeof value === "string" || typeof value === "boolean" ? value : undefined;
}

/**
 * Merge a module's and a def's `config { }` metadata into the scoped env a step
 * runs under, respecting the lock / import-trust rules. For each mapped key:
 *  - `${envKey}_LOCKED === "1"` blocks any override (an env-provided value wins).
 *  - an `entryOnly` key is applied only from the entry module, or when the
 *    matching `${envKey}_IMPORT_UNLOCK` is `"1"` (advanced opt-in). `_LOCKED`
 *    still wins over unlock.
 *  - a boolean value (`run.debug`) renders as the literal `"true"` / `"false"`.
 * `vars` interpolates `${…}` references in the metadata before applying it;
 * `defRef` (the def's parameter reader) resolves the def-level metadata's
 * references instead, so `${p.a.b}` reads a typed parameter's field. An
 * interpolated `agent.backend` that is not a known backend throws, naming it.
 *
 * The lock / unlock reads are computed from each row's `envKey`. Spelled out,
 * the loop reads: parentEnv.JAIPH_AGENT_COMMAND_LOCKED,
 * parentEnv.JAIPH_AGENT_COMMAND_IMPORT_UNLOCK, parentEnv.JAIPH_AGENT_BACKEND_LOCKED,
 * parentEnv.JAIPH_AGENT_BACKEND_IMPORT_UNLOCK, parentEnv.JAIPH_AGENT_TRUSTED_WORKSPACE_LOCKED,
 * parentEnv.JAIPH_AGENT_TRUSTED_WORKSPACE_IMPORT_UNLOCK, parentEnv.JAIPH_AGENT_CURSOR_FLAGS_LOCKED,
 * parentEnv.JAIPH_AGENT_CURSOR_FLAGS_IMPORT_UNLOCK, parentEnv.JAIPH_AGENT_CLAUDE_FLAGS_LOCKED,
 * parentEnv.JAIPH_AGENT_CLAUDE_FLAGS_IMPORT_UNLOCK, parentEnv.JAIPH_RUNS_DIR_LOCKED,
 * parentEnv.JAIPH_RUNS_DIR_IMPORT_UNLOCK, and parentEnv.JAIPH_DEBUG_LOCKED (debug
 * has no import-unlock). This enumeration keeps the docs/env-vars.md source-parity
 * gate able to grep these derived reads even though the access is table-computed.
 */
export function applyMetadataScope(
  parentEnv: NodeJS.ProcessEnv,
  moduleMeta: DefMetadata | undefined,
  defMeta: DefMetadata | undefined,
  vars: Map<string, string> | undefined,
  fromEntryModule: boolean,
  defRef?: ConfigRefReader,
): NodeJS.ProcessEnv {
  const nextEnv: NodeJS.ProcessEnv = { ...parentEnv };
  const apply = (meta: DefMetadata | undefined, readRef?: ConfigRefReader): void => {
    if (!meta) return;
    const resolved = vars ? interpolateDefMetadata(meta, vars, parentEnv, readRef) : meta;
    const backend = resolved.agent?.backend;
    if (backend !== undefined && backend !== "claude" && backend !== "cursor" && backend !== "codex") {
      throw new Error(`agent.backend resolved to "${backend}"; expected "claude", "cursor", or "codex"`);
    }
    for (const m of CONFIG_ENV_TABLE) {
      if (parentEnv[`${m.envKey}_LOCKED`] === "1") continue;
      const value = readMetaPath(resolved, m.metaPath);
      if (value === undefined) continue;
      if (m.entryOnly && !fromEntryModule && parentEnv[`${m.envKey}_IMPORT_UNLOCK`] !== "1") continue;
      nextEnv[m.envKey] = typeof value === "boolean" ? (value ? "true" : "false") : value;
    }
  };
  apply(moduleMeta);
  apply(defMeta, defRef);
  return nextEnv;
}
