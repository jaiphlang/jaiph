// Second group of eager command entry points, re-exported through ./entries.ts
// so both files stay under the import fan-out cap (docs/agent-analyzability.md).
// Explicit named re-exports only.
export { runMcp } from "./mcp";
export { runUsage } from "./usage";
