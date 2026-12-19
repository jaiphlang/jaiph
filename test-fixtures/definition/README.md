# Go-to-declaration fixture

One workspace and one case list (`cases.json`: a 1-based cursor in `main.jh`
and the expected target, or `null`) shared by three tests:

- `src/transpile/definition.test.ts` calls the resolver (`findDefinition`).
- `plugins/vscode/test/definition.test.ts` calls the VS Code definition provider (`jaiph definition`).
- `plugins/zed/test/definition.test.mjs` sends `textDocument/definition` to `jaiph lsp`.

Each test copies this directory to a temp workspace and moves `libs/` to
`.jaiph/libs/`, so `import "acme/tools"` exercises the library fallback.
`main.jh` sits at the workspace root, where workspace auto-detection finds
`.jaiph/` even under the macOS temp tree.
