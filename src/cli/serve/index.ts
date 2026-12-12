// Curated entry for the serve slice. The `jaiph serve` command (in the
// commands composition root) wires these four modules together; grouping their
// public symbols here keeps that command's fan-out bounded. Explicit named
// re-exports only — no `export *` barrel (docs/agent-analyzability.md).
export { ServeHandler } from "./handler";
export type { RunRecord, RunStatus, ServeHandlerOptions } from "./handler";
export { createAuthenticator } from "./auth";
export type { AuthConfig, Authenticator } from "./auth";
export { loadPersistedRuns, persistRunRecord, markServeManaged, removeRunDir } from "./run-store";
export { createHttpServer, listen } from "./server";
// Startup guard for the serve command: reject a def whose REST name collides
// with a reserved route. Re-exported here (from the shared tool-derivation
// module) so the command imports it alongside the rest of its serve surface.
export { assertServeToolNames } from "../shared/mcp-tools";
// Maps a validated arg map to positional argv for a run. Re-exported here so the
// serve command imports it alongside the rest of its serve surface.
export { positionalToolArgs } from "../shared/tool-args";
// `GET /usage` reader, wired by the serve command with the entry config backend.
export { defaultUsageBackend, readAgentUsage } from "../shared/agent-usage";
