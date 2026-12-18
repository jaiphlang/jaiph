// Read-only source commands, loaded lazily by the CLI dispatcher (src/cli/index.ts)
// through this one module: `graph` (execution-flow chart) and the editor
// commands `definition` / `lsp` (go to declaration). Explicit named re-exports
// only (docs/agent-analyzability.md).
export { runGraph } from "./graph";
export { runDefinition, runLsp } from "./definition";
