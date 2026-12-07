// Enforces the agent-analyzability import graph: the layer DAG and no-cycles
// invariant from docs/agent-analyzability.md. `npm run arch:check` runs this.
// Layer paths (downward-only imports):
//   4 CLI       src/cli/**, src/cli.ts
//   3 Runtime   src/runtime/**            (may reuse compile only through the
//                                          single public entry src/transpiler.ts)
//   2 Compile   src/transpile/**, src/transpiler.ts
//   1 Parse/fmt src/parse/**, src/parser.ts, src/format/**
//   0 Shared    src/types.ts, src/errors.ts, src/diagnostics.ts, src/version.ts,
//               src/env-reserved.ts, src/inline-script-name.ts, src/field-path.ts
// The table in docs/agent-analyzability.md is authoritative; keep these in sync.

const LAYER0 =
  "^src/(types|errors|diagnostics|version|env-reserved|inline-script-name|prompt-schema|field-path)\\.ts$";
const LAYER1 = "^src/(parse/|parser\\.ts$|format/)";
const LAYER2 = "^src/(transpile/|transpiler\\.ts$)";
// Graph (model/builder/emitter) sits above compile and below cli: it reuses the
// parse and transpile public entries and types, never runtime or cli.
const LAYER_GRAPH = "^src/graph/";
const LAYER3 = "^src/runtime/";
const LAYER4 = "^src/(cli/|cli\\.ts$)";

// CLI slice isolation: these vertical slices must not import each other's
// private files. Cross-slice reuse goes through src/cli/shared/** or lower-layer
// public entries. See docs/agent-analyzability.md "CLI slice isolation".
// `commands` is the composition root: it wires the other slices together, so it
// is allowed to import them. CLI_PEER_SLICE (commands excluded) is the set of
// slices that must NOT import each other — peer coupling is the real
// analyzability problem the rule targets.
const CLI_SLICE = "^src/cli/(commands|run|serve|mcp|exec|telemetry)/";
const CLI_PEER_SLICE = "^src/cli/(run|serve|mcp|exec|telemetry)/";

module.exports = {
  forbidden: [
    {
      name: "no-circular",
      comment:
        "Cycles break the 'direct deps' interfaces suffice' analyzability story: each side needs the other's body.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "layer0-shared-leaf-no-upward",
      comment:
        "Shared leaf (layer 0) may import only other layer-0 files, never parse/format/transpile/runtime/cli.",
      severity: "error",
      from: { path: LAYER0 },
      to: { path: `${LAYER1}|${LAYER2}|${LAYER3}|${LAYER4}` },
    },
    {
      name: "layer1-parse-format-no-upward",
      comment:
        "Parse/format (layer 1) may import only layer 0, never transpile/runtime/cli.",
      severity: "error",
      from: { path: LAYER1 },
      to: { path: `${LAYER2}|${LAYER3}|${LAYER4}` },
    },
    {
      name: "layer2-transpile-no-upward",
      comment:
        "Compile (layer 2) must not import runtime or cli (generalizes no-runtime-imports.test.ts).",
      severity: "error",
      from: { path: LAYER2 },
      to: { path: `${LAYER3}|${LAYER4}` },
    },
    {
      name: "layer3-runtime-no-cli",
      comment: "Runtime (layer 3) must not import cli (layer 4).",
      severity: "error",
      from: { path: LAYER3 },
      to: { path: LAYER4 },
    },
    {
      name: "layer3-runtime-only-transpile-public-graph",
      comment:
        "Runtime may reuse the transpile package only through its single public entry (src/transpiler.ts, which re-exports the module-graph API), never src/transpile/** internals (validators, emit, module-graph.ts, etc.).",
      severity: "error",
      from: { path: LAYER3 },
      to: { path: "^src/transpile/" },
    },
    {
      name: "no-deep-imports-into-parse",
      comment:
        "Parse is a deep module: code OUTSIDE the parse package imports only its public entry (src/parser.ts), never src/parse/** internals. Add a named re-export to src/parser.ts instead of reaching in.",
      severity: "error",
      from: { pathNot: "^src/(parse/|parser\\.ts$)" },
      to: { path: "^src/parse/" },
    },
    {
      name: "no-deep-imports-into-transpile",
      comment:
        "Transpile is a deep module: code OUTSIDE the transpile package imports only its single public entry (src/transpiler.ts, which re-exports the module-graph API), never module-graph/validator/emit/build internals. Add a named re-export to src/transpiler.ts instead of reaching in.",
      severity: "error",
      from: { pathNot: "^src/(transpile/|transpiler\\.ts$)" },
      to: { path: "^src/transpile/" },
    },
    {
      name: "no-deep-imports-into-runtime",
      comment:
        "Runtime is a deep module: code OUTSIDE the runtime package imports only its public entries — src/runtime/index.ts (production surface) or src/runtime/testing.ts (named test seams for cross-package *.test.ts) — never src/runtime/** internals (embedded-assets, kernel/*). Add a named re-export to src/runtime/index.ts (production) or src/runtime/testing.ts (test-only seams) instead of reaching in.",
      severity: "error",
      from: { pathNot: "^src/runtime/" },
      to: { path: "^src/runtime/", pathNot: "^src/runtime/(index|testing)\\.ts$" },
    },
    {
      name: "graph-no-upward",
      comment:
        "Graph (src/graph/**) may import only the parse/transpile public entries and the shared leaf, never runtime or cli.",
      severity: "error",
      from: { path: LAYER_GRAPH },
      to: { path: `${LAYER3}|${LAYER4}` },
    },
    {
      name: "no-deep-imports-into-graph",
      comment:
        "Graph is a deep module: code OUTSIDE the graph package imports only its public entry (src/graph/index.ts), never src/graph/** internals (build.ts, mermaid.ts, model.ts). Add a named re-export to src/graph/index.ts instead of reaching in.",
      severity: "error",
      from: { pathNot: "^src/graph/" },
      to: { path: "^src/graph/", pathNot: "^src/graph/index\\.ts$" },
    },
    {
      name: "no-deep-imports-into-format",
      comment:
        "Format is a deep module: code OUTSIDE the format package imports only its public entry (src/format/index.ts), never src/format/** internals (emit.ts). Add a named re-export to src/format/index.ts instead of reaching in.",
      severity: "error",
      from: { pathNot: "^src/format/" },
      to: { path: "^src/format/", pathNot: "^src/format/index\\.ts$" },
    },
    {
      name: "no-cross-cli-slice-imports",
      comment:
        "Peer CLI slices (run/serve/mcp/exec/telemetry) are vertical features that must not import each other's private files. Cross-slice reuse goes through src/cli/shared/** or a lower-layer public entry. `commands` is the composition root and is deliberately absent from `from` (CLI_PEER_SLICE): it may import any slice to wire them together. The $1 backreference lets same-slice imports through: to.pathNot excludes the slice captured in from.path.",
      severity: "error",
      from: { path: CLI_PEER_SLICE },
      to: { path: CLI_SLICE, pathNot: "^src/cli/$1/" },
    },
    {
      name: "config-only-layer0-and-parser",
      comment:
        "src/config.ts is a shared helper imported by runtime and cli; it may import only the layer-0 leaves and the parse public entry (src/parser.ts), never parse internals, transpile, runtime, or cli. See docs/agent-analyzability.md.",
      severity: "error",
      from: { path: "^src/config\\.ts$" },
      to: { path: "^src/", pathNot: `${LAYER0}|^src/parser\\.ts$|^src/config\\.ts$` },
    },
    {
      name: "no-shared-imports-run",
      comment:
        "src/cli/shared is the slice-neutral host-execution core (env, lifecycle, events, hooks, the host launcher, the workflow-call executor). serve/mcp reach host runs through it, so it must not import the interactive `run` slice — that would make serve/mcp transitively depend on run. Move what shared needs down into shared instead.",
      severity: "error",
      from: { path: "^src/cli/shared/" },
      to: { path: "^src/cli/run/" },
    },
    {
      name: "no-orphans",
      comment:
        "Orphan modules (no incoming or outgoing deps) are usually dead code or a missing wiring.",
      severity: "warn",
      from: {
        orphan: true,
        pathNot: [
          "\\.d\\.ts$",
          "(^|/)tsconfig\\.json$",
          "\\.test\\.ts$",
          "\\.acceptance\\.test\\.ts$",
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
