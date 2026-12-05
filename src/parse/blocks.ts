// Top-level block parsers, grouped so the module dispatcher (`parse-module.ts`)
// reaches them through one import instead of six — keeping its fan-out under the
// analyzability cap. Each is a multi-line construct the dispatcher hands the
// `BodyCursor` and the position of its first line to; each returns the position
// after its last line. Explicit named re-exports only
// (docs/agent-analyzability.md).
export { parseConfigBlock } from "./metadata";
export { parseScriptBlock } from "./scripts";
export { parseDefBlock } from "./defs";
export { parseTestBlock } from "./tests";
export { parseEnvDecl } from "./env";
export { parseTypeDeclBlock } from "./type-decl";
