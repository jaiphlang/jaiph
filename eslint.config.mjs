import importPlugin from "eslint-plugin-import";
import tsParser from "@typescript-eslint/parser";

// Enforces the agent-analyzability fan-out and file-size caps from
// docs/agent-analyzability.md: production units under src/ stay at
// <= 8 runtime imports (import/max-dependencies, type imports ignored) and
// <= 400 non-blank, non-comment lines (max-lines). `npm run lint` runs this
// with --max-warnings 0, and CI's unit-test job gates on it.
//
// Grandfathering is a ratchet, not an exemption (baseline policy in the ADR):
// files that already exceed a cap get a minimal per-file override that does NOT
// turn the rule off. Instead it sets the rule's max to the file's measured
// value today, so the file passes exactly at its current size/fan-out and one
// more counted line or import source fails lint. The global max is never
// raised, so any NEW violation still fails, and a split must lower the per-file
// max in the same change (the caps test asserts each max equals the measured
// value). Splitting these files to remove the overrides is follow-up work.
export default [
  // Caps target production units an agent must load to reason about behavior.
  // Test files legitimately import many modules and run long (full-output
  // assertions), so they are out of scope for these two rules.
  {
    ignores: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.acceptance.test.ts",
      "dist/**",
    ],
  },
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
    },
    plugins: { import: importPlugin },
    rules: {
      "import/max-dependencies": ["error", { max: 8, ignoreTypeImports: true }],
      "max-lines": [
        "error",
        { max: 400, skipBlankLines: true, skipComments: true },
      ],
    },
  },

  // --- Grandfathered violators (pre-existing; ratcheted, do not extend) ---
  // Each override below pins the cap the file breaks today to the file's
  // measured value (not "off"), with a one-line reason. Twelve of the original
  // sixteen grandfathered files were split into sibling modules and
  // de-grandfathered in this task (mcp, serve, generation, cli/index,
  // workflow-call, parser, runtime/index, validate, validate-step, format/emit,
  // kernel/prompt); parse/workflow-brace was split into the def-body statement
  // modules later. The three below remain: each is an exceptionally large /
  // tightly-coupled unit whose split needs a multi-file decomposition of its
  // own, and is explicit follow-up work out of scope for this change. The
  // per-file max freezes the current size/fan-out, so growth fails lint and a
  // split must lower the number here in the same change.
  {
    // 250 counted lines + 23 distinct runtime imports (measured 2026-11-27):
    // the `jaiph run` orchestrator wires parse/transpile/runtime + run-slice
    // helpers. The pre-launch render (intro.ts), live progress session
    // (progress-session.ts), and result report (report.ts) were extracted to
    // run-slice siblings, so the file now fits the line cap; the remaining
    // fan-out is the composition root wiring those phases together. Reaching
    // <= 8 would need the parse/launch wiring pushed into shared helpers —
    // deferred as explicit follow-up. Maxima pinned to the measured values;
    // lower them on split.
    files: ["src/cli/commands/run.ts"],
    rules: {
      "import/max-dependencies": ["error", { max: 23, ignoreTypeImports: true }],
      "max-lines": ["error", { max: 250, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    // 628 counted lines + 15 distinct runtime imports (measured 2026-11-27):
    // the HTTP handler dispatches every /v1 + /mcp route inline; a clean split
    // is per-route handler modules behind a small router — deferred as explicit
    // follow-up. Maxima pinned to the measured values; lower them on split.
    files: ["src/cli/serve/handler.ts"],
    rules: {
      "import/max-dependencies": ["error", { max: 15, ignoreTypeImports: true }],
      "max-lines": ["error", { max: 628, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    // 1858 counted lines + 27 distinct runtime imports (measured 2026-11-27):
    // the workflow kernel interpreter, the single largest unit in the tree.
    // Script subprocess execution was extracted to script-process.ts, then the
    // async-handle subsystem to output-handles.ts and the config-to-env table to
    // config-env-table.ts — the latter two trade 156 counted lines for two
    // cohesive sibling imports (fan-out 25 -> 27). Further splitting into
    // step-executor siblings is the biggest queued decomposition — deferred as
    // explicit follow-up. Maxima pinned to the measured values; lower them on split.
    files: ["src/runtime/kernel/node-workflow-runtime.ts"],
    rules: {
      "import/max-dependencies": ["error", { max: 27, ignoreTypeImports: true }],
      "max-lines": ["error", { max: 1812, skipBlankLines: true, skipComments: true }],
    },
  },
];
