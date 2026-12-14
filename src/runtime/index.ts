// Public entry for the runtime package (layer 3). Code OUTSIDE src/runtime/
// imports ONLY this file; everything under src/runtime/** stays private (the
// deep-module contract in docs/agent-analyzability.md, enforced by the
// `no-deep-imports-into-runtime` rule in .dependency-cruiser.cjs). This surface
// is curated for the CLI and other outsiders — graph construction, launch and
// runner entry points, emit/redact/portability helpers, embedded assets, and
// run-tree param display. Add a named re-export here rather than letting a
// caller reach into a kernel internal. The kernel's CLI-facing symbols are
// grouped behind `./kernel` so this entry stays low fan-out.
export {
  buildRuntimeGraph,
  runWorkflowRunner,
  WORKFLOW_RUNNER_ARG,
  spawnJaiphWorkflowProcess,
  runTestFile,
  CHAIN_KEY_ENV,
  generateChainKey,
  writeChainKey,
  verifyRunJournal,
  redactCredentials,
  canUseAnsi,
  killProcessTree,
  isLeaderTerminationPending,
  resolveShell,
  buildStepDisplayParamPairs,
  filterTerminalText,
  type RuntimeGraph,
} from "./kernel";
// Typed entry-argument check + canonical JSON, shared with the CLI so `jaiph mcp`
// and `jaiph serve` validate a typed `tools/call` / request body through the exact
// same strict entry check the runner uses (identical canonicalisation and errors).
export { checkEntryArg, canonicalJson, entryWireArg, ABSENT_ARG, type RecordValue } from "./kernel/schema";
export {
  isEnvAllowed,
  isRunnerEnvAllowed,
  buildRunnerBaseEnv,
  scrubPromptEnv,
  BACKEND_CREDENTIAL_KEYS,
  defaultAgentBackend,
  type AgentBackend,
} from "./kernel/env-allowlist";
// Claude reset-time parser, shared with `jaiph usage` / `GET /usage`.
export { parseResetText } from "./kernel/prompt-limit";
export { ENV_GRANT_FILE_ENV, writeEnvGrantFile, readEnvGrantFile } from "./kernel/env-grant-file";
export { CHAIN_KEY_FILE_ENV, writeChainKeyFile, readChainKeyFile } from "./kernel/chain-key-file";

// The shared config-key → `JAIPH_*` env-var table. The runtime's
// `applyMetadataScope` and the CLI's `resolveRuntimeEnv` both drive off it.
export { CONFIG_ENV_TABLE, readMetaPath, type ConfigEnvMapping } from "./kernel/config-env-table";

// Assets embedded into the runtime bundle (skill doc, Swagger UI).
export {
  JAIPH_SKILL_MD_BASE64,
  SWAGGER_UI_BUNDLE_JS_BASE64,
  SWAGGER_UI_CSS_BASE64,
  decodeEmbeddedAsset,
} from "./embedded-assets";
