---
title: CLI
permalink: /reference/cli
diataxis: reference
redirect_from:
  - /cli
  - /cli.md
---

# CLI

This page is the complete inventory of the `jaiph` CLI: every subcommand, every flag, and every behavior that affects the exit code. It does not explain how to choose between commands — see [Why Jaiph](why-jaiph.md) for context and the how-to pages for recipes.

The published `jaiph` bin is `node dist/src/cli.js` (npm) or the standalone `dist/jaiph` (Bun-compiled). Both dispatch through `src/cli/index.ts`. Install it with the curl / PowerShell installer or with `npm i -g jaiph` — see [Install & switch versions](setup.md).

## Invocation forms

| Form | Effect |
|---|---|
| `jaiph` | Print the overview and exit `0`. |
| `jaiph --help` / `-h` | Print the overview and exit `0`. |
| `jaiph --version` / `-v` | Print the CLI version and exit `0`. |
| `jaiph <subcommand> [-h \| --help]` | Print the subcommand's usage (flags + one example) and exit `0`. Recognised anywhere in the arg list before `--`. (`compile` scans help inline with no `--` cutoff, so it is recognised at any position — see [`jaiph compile`](#jaiph-compile).) |
| `jaiph <path>` | File shorthand. Paths ending in `*.test.jh` route to `jaiph test`; other `*.jh` paths route to `jaiph run`. Non-existent paths fall through to normal command parsing. |
| `jaiph --mcp <file.jh>` | Alias for `jaiph mcp <file.jh>`, dispatched alongside the subcommand. |
| `jaiph <unknown>` | Print `Unknown command: <name>`, repeat the overview, exit `1`. |

The reserved internal marker `__workflow-runner` is excluded from `--help`/usage and from the file-shorthand path; it is used by `process.execPath` self-spawn (see [Architecture — Distribution: Node vs Bun standalone](architecture.md#distribution-node-vs-bun-standalone)).

## Subcommand summary

| Subcommand | Purpose |
|---|---|
| `run` | Compile, launch, and observe one run on the host. |
| `test` | Execute `*.test.jh` blocks in-process with mocks. |
| `compile` | Multi-error validation pass — no `scripts/` emission, no runtime spawn. |
| `graph` | Print a def's execution flow as a Mermaid `flowchart TD` — validates only, nothing runs. |
| `definition` | Print the declaration a name at a position resolves to (go to declaration, for editors). |
| `lsp` | Language server on stdio that answers `textDocument/definition` and `textDocument/formatting` (for editors). |
| `format` | Rewrite `.jh` / `.test.jh` files into canonical style. |
| `init` | Initialize `.jaiph/` directory layout in a workspace. |
| `install` | Install project-scoped libraries from the registry or git URLs. |
| `use` | Reinstall `jaiph` globally with a selected version or channel. |
| `mcp` | Serve a file's exported defs as MCP tools over stdio (newline-delimited JSON-RPC). |
| `serve` | Serve a file's exported defs as an HTTP API, with an OpenAPI document and an embedded Swagger UI. |

To read how much of an agent credential's plan is left, call `usage("claude" | "cursor" | "codex")` from the stdlib `usage.jh` in a workflow. The [jaiphlang stdlib README](https://github.com/jaiphlang/jaiph/blob/main/.jaiph/libs/jaiphlang/README.md) describes the typed result. [Configuration — Prompt retry on transport failure](configuration.md#prompt-retry-on-transport-failure) explains how a prompt that hits a usage limit fails.

## `jaiph run`
{: #jaiph-run}

Compile and execute `export def main` in the input file.

```text
jaiph run [--target <dir>] [--raw] [--workspace <dir>] [--env KEY[=VALUE]]... <file.jh> [--] [args...]
```

The input must be a single existing `.jh` file. A missing or unreadable path exits non-zero and prints one line to stderr, `jaiph run: cannot read <path>`, naming the path you gave with no stack trace or raw errno text. A path that exists but is not a regular `.jh` file exits non-zero with `jaiph run expects a single .jh file`.

Positional `args…` bind to `main`'s parameters by position. A `string`, `string?`, or string-enum [typed parameter](language.md#typed-parameters) takes the argument as **raw text**, never JSON-decoded — `jaiph run f.jh hello` binds `hello`, and `jaiph run f.jh '"hi"'` binds `"hi"` with its quotes — so adding a type to a parameter never changes how you quote it on the command line; an enum checks the raw text against its members. Every other typed parameter (`number`, `boolean`, record, array) takes one JSON value as text, parsed before the first step; a malformed argument exits non-zero with `argument "<name>": …` (for example `argument "n": expected number, got "x"`) and runs no step. A missing required argument fails the same way, before any step, with `missing argument "<name>"`. An [optional parameter](language.md#typed-parameters) (`name: T?`) may be left off: an omitted trailing argument is absent, and an explicit `""` is a present empty string for `string?` (a parse error for a `number?`, record, or array type). A [defaulted parameter](language.md#typed-parameters) (`name: T = default`) may be left off the same way: an omitted argument takes the default, and an explicit `""` is a present empty string for `string` (not the default), a parse error for a non-string type.

Every run executes on the host. Isolation is an outer concern: wrap jaiph in a container, a pod, or a CI runner if wanted. Shared flags (`--workspace`, `--env`) mean the same thing on `jaiph run`, `jaiph serve`, and `jaiph mcp` (precedence: CLI flags > `JAIPH_*` env vars > module config metadata > defaults) — see [Configuration — Precedence](configuration.md#precedence) and [Environment variables — Precedence](env-vars.md#precedence). Flags belonging to another command (`--host`, `--port`) and unknown flags are usage errors, never positionals.

### Flags

| Flag | Argument | Effect |
|---|---|---|
| `--target` | `<dir>` | Keep emitted script files and run metadata under `<dir>` instead of a temp directory. |
| `--raw` | — | Skip the banner, live progress tree, hooks, and PASS/FAIL footer. The runner child inherits stdio; `__JAIPH_EVENT__` JSON lines go to stderr unchanged. |
| `--workspace` | `<dir>` | Override the workspace root used for library resolution. A missing value, missing path, or non-directory aborts with a specific message. There is no `JAIPH_WORKSPACE` env equivalent input — that name is reserved for the runner. |
| `--env` | `KEY=VALUE` or `KEY` | The only grant for `env { }` clauses on scripts and named prompts: a host key reaches a requesting subprocess only when `--env KEY=VALUE` or `--env KEY` names it. Ungranted, reserved, or invalid names fail with `E_ENV_MISSING`, `E_ENV_RESERVED`, or `E_ENV_INVALID` — see [Environment variables](env-vars.md#script-env). |
| `--` | — | End of Jaiph flags; remaining tokens are forwarded to `export def main`. |

### Pre-flight

After module-graph load, before the runner is spawned, the host CLI runs a credential pre-flight (`src/cli/shared/preflight-credentials.ts`). Missing credentials produce either `E_AGENT_CREDENTIALS` (hard error) or a warning depending on backend — see [Authenticate agent backends](agent-auth.md) and [Configuration — Credential pre-flight](configuration.md#credential-pre-flight). `jaiph run --raw` does not run the pre-flight.

### Progress markers

| Marker | Meaning |
|---|---|
| `▸` | Step started. |
| `✓` | Step completed successfully (with elapsed time). |
| `✗` | Step failed (with elapsed time). |
| `ℹ` | `log` message (blue marker and text; the tree prefix is dim; no elapsed time). |
| `!` | `logerr` message (red; rendered on stdout with the progress tree). |
| `⚠` | `logwarn` message and automatic leaf-step idle warnings (yellow; rendered on stdout with the progress tree). |
| `·` | Continuation marker (heartbeat lines in non-TTY mode). |
| ` ₁`, ` ₂`, … | Subscript prefix for `async` branch numbering. |

PASS line: `✓ PASS def main (0.2s)`. TTY runs append a transient `▸ RUNNING def <name> (X.Xs)` line that is replaced by the PASS/FAIL line on exit. `--raw` and non-TTY modes skip both. Disable color globally with `NO_COLOR=1`.

Non-TTY heartbeat cadence is controlled by `JAIPH_NON_TTY_HEARTBEAT_FIRST_SEC` (default `60`) and `JAIPH_NON_TTY_HEARTBEAT_INTERVAL_MS` (default `30000`, minimum `250`). A value below `250`, or a value that is not a number, is not clamped up to `250`. Jaiph uses the `30000` default instead. Leaf script and prompt steps emit a yellow `⚠` idle warning when they produce no stdout/stderr for `JAIPH_STEP_IDLE_WARN_SEC` (default `180`; `0` disables).

A leaf script step whose subprocess produces no stdout/stderr for `JAIPH_STEP_IDLE_KILL_SEC` (default `3600`, one hour; `0` disables) is terminated and fails. The runtime emits a red `LOGERR` line naming the step and how long it was silent, then kills the step's subprocess, so a stuck script cannot hold an overnight run open indefinitely. New output resets both the warn clock and the kill clock. The kill applies to script steps only; prompt steps get idle warnings but are not killed.

### Step display

Step lines include the kind (`def`, `prompt`, `script`) and name. Parameterised invocations append `key="value"` pairs in parentheses (positional params use `1=…` / `2=…`); whitespace is collapsed; values are truncated to 32 characters. Prompt step lines additionally show the backend name (or custom command basename), the effective model, and the first 24 characters of the prompt body in quotes: `▸ prompt claude sonnet "Classify this task…"` on start and `✓ prompt claude sonnet (5s)` on completion. Any trailing `key="value"` parameter pairs shown after the preview are capped at 96 characters in total. The model is the value passed to the backend (`agent.model` / `JAIPH_AGENT_MODEL` / a `--model` flag); it is a bare token between the backend and the quoted preview. When a built-in backend (cursor, claude, codex) auto-selects its own model, the token shows the literal `default` (`▸ prompt cursor default "…"`); it is omitted only for custom agent commands, which have no model concept (`▸ prompt my-agent "…"`).

### Return values

When `export def main` returns a value (success only), the runtime writes `return_value.txt` under the run directory. Interactive `jaiph run` prints that value on stdout after the PASS line, separated by a blank line. `jaiph run --raw` never prints it to stdout; the file alone is the contract. On a terminal the printed value has terminal control sequences stripped so untrusted output cannot rewrite the screen. Piped or redirected to a file it stays byte-exact (see [Architecture — Terminal-safe operator output](architecture.md#terminal-filter)).

### Run artifacts

Each run directory is `<JAIPH_RUNS_DIR>/<YYYY-MM-DD>/<HH-MM-SS>-<source>/`, UTC. `<source>` is `JAIPH_SOURCE_FILE` if set, otherwise the entry-file basename. A same-second collision against the same source (e.g. two concurrent `jaiph mcp`/`jaiph serve` calls) appends a short `-<run id prefix>` suffix instead of reusing the first run's directory. Layout pinned in [Architecture — Durable artifact layout](architecture.md#durable-artifact-layout).

Step `.out` files are written incrementally; consumers may `tail -f` them. `.out` / `.err` pairs are allocated at `STEP_START` with monotonic per-run sequence numbers (`%06d-<safe_name>.out|.err`).

### Failure footer

Interactive `jaiph run` only (`--raw` omits this block). On non-zero exit, the CLI emits a stderr footer with `Logs:`, `Summary:`, `out:` / `err:` paths, and an `Output of failed step:` excerpt. The fields are resolved from the last `STEP_END` object with non-zero `status` in `run_summary.jsonl`; `out_content` / `err_content` are preferred over `out_file` / `err_file`.

### Hook events

Hooks load from `~/.jaiph/hooks.json` (global) and `<project>/.jaiph/hooks.json` (project-local; project overrides global per event). Hooks run on the **host** CLI process. The project-local file runs only when the operator trusts the workspace with `JAIPH_TRUST_PROJECT_HOOKS=1`; absent the opt-in it is ignored with a stderr notice while the global file still runs. See [Add a hook](hooks.md) and [`JAIPH_TRUST_PROJECT_HOOKS`](env-vars.md).

## `jaiph test`

Execute `*.test.jh` blocks using the same `NodeWorkflowRuntime` as `jaiph run`, in-process, with mock support.

```text
jaiph test [--workspace <dir>] [--env KEY[=VALUE]]...     # grant use keys to script/named-prompt spawns (see below)
jaiph test                            # discover all *.test.jh under the workspace root
jaiph test <dir>                      # discover all *.test.jh recursively under <dir>
jaiph test <file.test.jh>             # run a single test file
```

| Invocation | Workspace root detection |
|---|---|
| `jaiph test` | Walk up from `process.cwd()` until `.jaiph` or `.git`; falls back to `process.cwd()`. |
| `jaiph test <dir>` | Walk up from the resolved `<dir>`. |
| `jaiph test <file>` | Walk up from the test file's directory. |

Auto-detection also checks ownership. The start directory is always eligible, whoever owns it. A strict ancestor (any directory above the start directory) is selected only when that directory and the `.jaiph` or `.git` marker it holds are both owned by the current effective user or by root. A marker another user planted in a shared ancestor (for example `/Users/Shared`, `/dev/shm`, or a group-writable projects root) is skipped with a one-line stderr notice that names the path, and the walk continues. Pass `--workspace <dir>` to select such a directory explicitly. On Windows, where files have no comparable owner, a drive root (`C:\`) is never auto-selected. `--workspace <dir>` overrides detection entirely and is not ownership-checked. A missing value, missing path, or non-directory aborts with a specific message, the same as [`jaiph run --workspace`](#jaiph-run).

Zero matches with no arguments (or with a directory containing no `*.test.jh` files) writes `jaiph test: no *.test.jh files found (nothing to do)` to stderr and exits `0`. An explicit file path that does not exist or is not `*.test.jh` exits `1`. Plain def files(`*.jh` without `.test`) are not supported as test entries. Extra positional tokens after the path are accepted but ignored.

`--env KEY[=VALUE]` (repeatable) grants keys to matching script and named-prompt `env { }` clauses, the same grant as `jaiph run --env`. Unlike `jaiph run`, there is no grant pre-flight: a requested key that was not granted does not fail the test — the key is simply absent in the subprocess env (mock the script or grant the key when the value matters). A bare `--env KEY` unset on the host still aborts with `E_ENV_MISSING`.

Assertions: `expect_contain`, `expect_equal`, `expect_not_contain` — see [Write & run tests](testing.md).

## `jaiph compile`
{: #jaiph-compile}

Parse modules and run `collectDiagnostics(graph)` — the same per-module validator as `jaiph run`, but collecting every recoverable error instead of stopping at the first — **without** writing `scripts/`, **without** calling `buildRuntimeGraph()`, and **without** spawning the run.

```text
jaiph compile [--json] [--workspace <dir>] <file.jh | directory> ...
```

At least one path is required. Unlike the other subcommands (which stop scanning for help at `--`), `compile` parses `-h` / `--help` inline in its argument loop, so a help flag is recognised at any position — before or after a path.

| Argument shape | Behaviour |
|---|---|
| File path (`*.jh` or `*.test.jh`) | Expanded to the transitive import closure. Each module in the union is parsed and validated once. |
| Directory path | Tree scanned for `*.jh` files; `*.test.jh` is **skipped** (use an explicit file path to validate a test module). Each non-test `*.jh` is treated as an entrypoint and its closure merged into the validation set. |

| Flag | Effect |
|---|---|
| `--json` | On success, print `[]` to stdout. On failure, print one JSON array of `{ file, line, col, code, message }` diagnostics to stdout and exit `1`. |
| `--workspace <dir>` | Override library resolution root for all reached modules. Without it, the workspace is auto-detected per path. |

Within each entry's import closure, diagnostics are sorted by `(file, line, col)`; when multiple entry points are supplied, those batches are appended in discovery order (not re-sorted globally). Without `--json`, the same set is written to stderr as `path:line:col CODE message` lines. Any non-empty diagnostic set exits `1`. Parser/loader failures abort the affected entry's closure with a single diagnostic for that entry; siblings continue.

## `jaiph graph`
{: #jaiph-graph}

Print one def's execution flow as a Mermaid [`flowchart TD`](https://mermaid.js.org/syntax/flowchart.html) document to stdout, then exit `0`. Like [`jaiph compile`](#jaiph-compile), it loads the file's import closure with `loadModuleGraph`, validates it with `collectDiagnostics`, and **runs nothing**: no `scripts/` are emitted, no agent or prompt is called, and no workflow runner is spawned. GitHub renders the output inline (the `async` fork bar needs Mermaid 11.3 or later), so you can paste it straight into a PR or a doc.

```text
jaiph graph [--def <name>] [-d <n|all>] [-i <n|all>] [-l] [--workspace <dir>] <file.jh>
```

The entry def is `main` by default; `--def <name>` graphs any def in the file, exported or not. A `*.test.jh` argument is a usage error.

| Flag | Argument | Effect |
|---|---|---|
| `--def` | `<name>` | Entry def to graph. Default `main`. A missing name exits `1` with the error naming the def and listing the defs that exist. |
| `-d`, `--depth` | `<n>` or `all` | Def-call levels drawn below the entry def. Default `3`. Route targets of the entry file's channels count as one level. |
| `-i`, `--import-depth` | `<n>` or `all` | Import hops from the entry file whose defs are drawn. Default `1`. |
| `-l`, `--libs` | — | Also draw defs of library modules (under `<workspace>/.jaiph/libs/`); they still count against `--depth`. Off by default. |
| `--workspace` | `<dir>` | Workspace root for import resolution. Without it, auto-detected from the `.jh` file. |

A limit that is not a non-negative integer or `all` is a usage error (exit `1`). Validation runs first: any diagnostic is written to stderr as `path:line:col CODE message` with exit `1` and nothing on stdout (same shape as `jaiph compile`). Node ids are deterministic (`n1`, `n2`, … in depth-first source order), so the same input gives byte-identical output.

A def left out by a limit is drawn as a dashed call node with no subgraph, and the output ends with a Mermaid comment counting those defs and naming the flags that draw them, for example `%% collapsed: 2 defs beyond --depth 3, 4 library defs (use -d all, -l to expand)`. For how to read the chart and rendered examples, see [Execution flow](execution-flow.md).

## `jaiph definition` and `jaiph lsp`
{: #jaiph-definition}

These two commands give editors go to declaration, which means jumping from a name to the place where it is declared. Both commands use one resolver in the compiler (`findDefinition`, `src/transpile/definition.ts`). The [VS Code extension](https://github.com/jaiphlang/jaiph/tree/main/plugins/vscode) calls `jaiph definition`, and the [Zed extension](https://github.com/jaiphlang/jaiph/tree/main/plugins/zed) starts `jaiph lsp`. The resolver reads the source text only, so it doesn't validate or run anything, and it still answers while the file has errors.

```text
jaiph definition [--stdin] [--workspace <dir>] <file.jh> <line> <col>
jaiph lsp
```

`jaiph definition` prints one JSON line and exits `0`. The line is the declaration, e.g. `{"file":"/abs/path.jh","line":3,"col":5}`, or `null` when there is nothing to jump to. Lines and columns are 1-based, and columns count UTF-16 code units, the same way LSP does. With `--stdin`, the command reads the file's text from stdin, so an editor can pass an unsaved buffer. `--workspace <dir>` sets the root for `.jaiph/libs` imports. Without it, the root is detected from the file, as in [`jaiph compile`](#jaiph-compile).

`jaiph lsp` is a language server that speaks the Language Server Protocol (LSP) over stdio. It advertises `definitionProvider`, `documentFormattingProvider`, and full-text sync, and it uses the text of open buffers for each request. It answers `initialize`, `shutdown`, `textDocument/definition`, and `textDocument/formatting`, and it returns error `-32601` for any other request. A `textDocument/formatting` reply is one edit that replaces the whole buffer with the text [`jaiph format`](#jaiph-format) writes for it (`[]` when nothing changes); a buffer that does not parse gets error `-32603` with the parse error.

A name resolves to the declaration the compiler resolves at that spot:

| Click on | Opens |
|---|---|
| A call or reference to a `script`, named `prompt`, `def`, `const`, or `type` (also `export` and nested ones, parameters, and local `const`s) | That declaration's name. `${name}` and `name.field` land on `name`, because the field is not a declaration. |
| The path of `import "…" as alias`, or a bare `alias` | The imported file, resolved like the compiler (relative first, `.jh` appended unless the path already ends in `.jh`, then `<workspace>/.jaiph/libs/<lib>/…` for a path with `/`). |
| The path of `import script "…" as name`, or a use of `name` | The script file (relative only, nothing appended). |
| `alias.name` | `name` in the imported module, when it is an exported `def`, `script`, `prompt`, or `type`. A `const` is not exported, so `alias.const` does not jump. |

A click on a declaration's own name stays where it is. These places do not jump:

- a comment, a script body, or a keyword
- string text outside `${…}`
- an import whose file does not exist
- an env key (a key in `env { KEY }`, `host.KEY`, `${host.KEY}`), because an env key is not a declaration. In `PGHOST: db.host`, `db` still jumps to `const db`.

## `jaiph format`

Reformat `.jh` / `.test.jh` files into canonical style.

```text
jaiph format [--check] [--indent <n>] <path.jh ...>
```

Paths must end with `.jh`. Formatting is idempotent. Comments and shebangs are preserved. Non-prompt triple-quoted bodies (`const` / `log` / …) emit verbatim (author margin preserved via trivia). Triple-quoted **prompt** bodies and fenced script bodies are stored dedented in the AST; the formatter re-indents inner lines by one level relative to the surrounding scope. A bare `stdin name` / `stdin name.field` operand is preserved (not rewritten to `"${…}"`); an already-quoted operand stays quoted.

| Flag | Argument | Default | Effect |
|---|---|---|---|
| `--indent` | `<n>` | `2` | Spaces per indent level. |
| `--check` | — | — | Verify without writing. Exit `0` when files match canonical form, `1` when any file would change. |

Top-level ordering: the formatter hoists `import`, `config`, and `channel` declarations to the top (in that order, preserving relative source order within each group). Other top-level definitions (`const`, `script`, `prompt`, `def`, `test`) keep their relative source order. Comments before a hoisted construct move with it; comments before non-hoisted definitions stay in place.

Top-level `const` quoting: the source delimiter is preserved per binding. Bare tokens stay bare, `"""…"""` values emit verbatim, and a double-quoted value stays double-quoted. The one exception is a double-quoted value whose content contains a `"` or a `\`: the formatter emits it as a `"""…"""` block so the text needs no escaping. The formatter never rewrites a quoted value as bare, or a bare token as quoted, based on the value's content (for example, whether it contains a space). A top-level record / array literal `const` is laid out the same way as a def-level literal `const`, including its annotation.

Blank-line preservation: a single blank line between steps inside a def body is preserved. Multiple consecutive blank lines collapse to one. Trailing blank lines before `}` are removed.

Removed `use` clause: `jaiph format` rewrites a leftover flat `use KEY …` list into the [`env { }` block](grammar.md#the-env-clause) that replaced it (`env { KEY }` on the declaration line for one key, one key per line otherwise) and exits `0`; `--check` reports such a file as needing formatting. Every other command rejects `use` with `E_PARSE`, and `format` still fails on any other parse error.

## `jaiph init`

```text
jaiph init [workspace-path]
```

The workspace path must be an existing directory (default `.`). A missing or unreadable path exits non-zero and prints one line to stderr, `jaiph init: cannot read <path>`, naming the path you gave with no stack trace or raw errno text. An existing path that is not a directory exits non-zero with `jaiph init expects a directory path, got: <path>`.

Creates the following under the target workspace:

| File | Content |
|---|---|
| `.jaiph/.gitignore` | Two-line file listing `runs` and `tmp`. If the file exists and does not match, the command exits non-zero. |
| `.jaiph/bootstrap.jh` | Canonical bootstrap file, made executable. The body is a triple-quoted multiline `prompt` that asks the agent to scaffold `.jh` files. Like `.gitignore`, if the file already exists and does not match the canonical template, the command exits non-zero. |
| `.jaiph/SKILL.md` | Copy of the skill markdown shipped with this `jaiph` build (see [`JAIPH_SKILL_PATH`](env-vars.md)). |

SKILL.md resolution order: `JAIPH_SKILL_PATH` (if set and the path exists) → install-relative paths (`jaiph-skill.md` next to the package tree, then `docs/jaiph-skill.md` next to the package) → the embedded copy baked into the binary. The current working directory is never consulted, so a cloned repository cannot supply the SKILL.md text. There is no "skip and warn" path; the file is always written.

`.jaiph` must be a real directory, and each existing target must be a regular file. If `.jaiph` is a symlink (to a directory or dangling) or any of the three targets is a symlink or other non-regular file, init exits non-zero (`jaiph init: .jaiph is not a real directory …` or `jaiph init: <file> is not a regular file …`) and writes nothing. Files are created and truncated without following symlinks.

## `jaiph install`

Install project-scoped libraries into `.jaiph/libs/<name>/` under the workspace root. Without `--workspace`, the workspace root is detected from `process.cwd()` (`detectWorkspaceRoot` — walks up until `.jaiph` or `.git`, with temp-directory guards and the [ownership rule](#jaiph-test) that skips an ancestor marker owned by another user).

```text
jaiph install [--force] [--workspace <dir>] [--allow-unpinned] [<name[@version]> | <repo-url[@version]> ...]
jaiph install [--force]                  # restore from lockfile
```

| Flag | Effect |
|---|---|
| `--force` | Delete and re-clone existing libraries. Accepted anywhere in the argument list. |
| `--allow-unpinned` | Install a registry entry that has no pinned `commit`. Without it, an unpinned registry entry is refused before any clone; with it, the install proceeds after a stderr warning. Does not affect git-URL installs. Accepted anywhere in the argument list. |
| `--workspace <dir>` | Workspace root holding `.jaiph/libs/` and `.jaiph/libs.lock` (default: auto-detect). A missing value, missing path, or non-directory aborts with a specific message. |

### Argument classification

| Argument shape | Resolution |
|---|---|
| Bare registry name matching `^[A-Za-z0-9_-]+(@[A-Za-z0-9._+/-]+)?$` (no `/`, no `:`) | Looked up in the registry index. Examples: `jaiphlang`, `mylib@v1.2`. |
| Anything else | Parsed as a git URL with optional trailing `@<version>`. Examples: `https://github.com/you/queue-lib.git`, `git@github.com:org/repo.git@main`. |

The resolved library name — a registry name, a git URL's last path segment (trailing slashes stripped, a trailing `.git` removed), or a lockfile entry's `name` — must match `/^[A-Za-z0-9_-]+$/`; a name that is empty, `.`, `..`, or contains `/` is rejected before any directory is created or removed, so it can never resolve outside `.jaiph/libs/`. A url or ref that starts with `-` is rejected for the same reason, and the `git clone` argv places `--` before the url.

The name check is lexical, so it cannot see a `.jaiph`, `.jaiph/libs`, or `.jaiph/libs.lock` that a repository committed as a **symlink**. `mkdirSync`, `rmSync`, `git clone`, and the lockfile write would otherwise follow such a link out of the checkout. Before reading the lockfile or touching any library directory, `jaiph install` requires that `.jaiph` and `.jaiph/libs` (when they exist) are real directories, that `.jaiph/libs` resolves to exactly `<workspace-root>/.jaiph/libs`, and that `.jaiph/libs.lock` is not a symlink. If any of these is a symlink, the command fails before any clone, delete, or write, so the link can never redirect those operations outside the checkout. The lockfile is itself written atomically. `jaiph install` writes it to a temp file in `.jaiph/`, then renames that file over `libs.lock`.

### Scheme allowlist

Remote registry and library URLs must use an allowed scheme. A value with an explicit URL scheme is accepted only for `https://`, `ssh://`, or `file://`; scheme-less paths and scp-style `git@host:path` remotes (which are SSH) are treated as local/SSH and accepted. `http://`, `git://`, and any other scheme are rejected before any fetch or clone with `... "<url>" uses disallowed scheme "<scheme>://" — only https:// and ssh:// are permitted for remote sources`.

### Post-clone hygiene

Each successful clone runs these checks before the lib counts as installed:

- **`.jh` module check** — at least one `*.jh` file must exist under the clone (recursive, `.git` skipped). Failure removes the directory and aborts with `lib "<name>" contains no .jh modules — not a jaiph library?`. No lock entry written.
- **Commit capture** — when the clone has a `.git` directory, `git rev-parse HEAD` is recorded as the 40-char `commit` on the lock entry. A clone with no usable git checkout leaves `commit` unset.
- **`.git` strip** — `<libDir>/.git` is removed recursively, right after the commit is captured and before the two checks below.
- **Pinned-commit check** — when the registry entry (or lock entry) carries a `commit`, the captured HEAD must equal it, or the directory is removed and the install fails with the locked vs cloned SHAs and the remedy. If the clone has a `commit` pin but no readable HEAD, the install also fails (the pin cannot be verified). This makes the *first* install from the registry authenticated, not just restore.
- **Detached signature check** — when the registry entry carries a `signature` (a detached minisign signature over the ASCII commit SHA), it is verified against the embedded `jaiph.pub` project key only, never a key supplied by the entry itself (a self-supplied key attests nothing an attacker controlling the entry could not forge). An invalid or unverifiable signature removes the directory and fails the install closed with `lib "<name>" signature verification failed for commit <sha>`.

### Restore-from-lockfile mode

`jaiph install` with no positional args reads `.jaiph/libs.lock` and clones each entry. A malformed lockfile (not an object, `libs` not an array, or an entry whose `name`/`url` is not a non-empty string or whose `version`/`commit`/`signature` is not a string) is an error naming the entry, and nothing is cloned or removed. Each entry's `url` must satisfy the [scheme allowlist](#scheme-allowlist). The registry is never contacted. Every entry must carry a `commit`; the cloned HEAD must match it, and on mismatch the directory is removed and the run fails with the locked vs cloned SHAs and the remedy. An entry without a `commit` (an older, unpinned lockfile) is refused before any clone — the run fails and nothing is cloned; re-run `jaiph install <name>` to re-pin it. When an entry also carries a `signature`, it is re-verified against the cloned commit with the same embedded project key as a named install, failing closed on mismatch.

### Parallel clones

Missing libraries are cloned with bounded concurrency (default **4 in flight**). The warm-skip pass runs before any clone. Independent clone failures still propagate; failed libraries are not added to the lockfile.

### Registry

| Aspect | Value |
|---|---|
| Source | `JAIPH_REGISTRY` (default `https://jaiph.org/registry`). Remote sources must satisfy the [scheme allowlist](#scheme-allowlist). |
| Loading | Loaded once per invocation when at least one positional argument is a bare name. URL-form installs and restore-from-lock never read the registry. |
| Disk paths | Values without a `://` scheme, or starting with `file://`, are read from disk (trusted-local, no signature check). Everything else is fetched via global `fetch`. |
| Signature verification | A remotely fetched index is verified against a detached `<source>.minisig` (minisign, `jaiph.pub` embedded as the trust anchor) before use. A missing, unsigned, or tampered index is rejected — the fetch fails closed. `jaiph.org` therefore serves `registry.minisig` alongside `registry`; see [Contributing](contributing.md#library-registry-signing). |
| Index format | `{ "libs": { "<name>": { "url": "<git-url>", "description": "<string>", "commit"?: "<40-hex>", "signature"?: "<minisig>" } } }`. Each key must match `^[A-Za-z0-9_-]+$`. `commit` (when present) pins the install; `signature` adds a per-library detached-signature check verified against the embedded `jaiph.pub` only. Other per-entry keys (including any `publicKey`) are accepted and ignored. |
| Pin requirement | Installing a bare registry name whose entry has **no `commit`** is refused before any clone (`lib "<name>" has no pinned commit in registry <source> — ...; re-run with --allow-unpinned to override`). This closes the supply-chain gap where a moved ref would run arbitrary code. Pass `--allow-unpinned` to install anyway after a stderr warning. The **shipped `docs/registry` index** pins every entry, and `npm run registry:build` (strict `requireCommit` validation) refuses to write an index whose entries are not all pinned. |
| Lookup errors | `lib "<name>" not found in registry <source>`, `failed to read registry <source>: <cause>`, `failed to fetch registry <source>: HTTP <status>`, `failed to fetch registry signature <source>.minisig: <cause>`, `failed to verify registry <source>: signature check failed against <source>.minisig`, `failed to parse registry <source>: <cause>`, `... uses disallowed scheme "<scheme>://" ...`. |

### Lockfile

`.jaiph/libs.lock` shape:

```json
{
  "libs": [
    {
      "name": "jaiphlang",
      "url": "https://github.com/jaiphlang/jaiphlang.git",
      "commit": "1a2b3c4d5e6f7890abcdef1234567890abcdef12"
    },
    {
      "name": "queue-lib",
      "url": "https://github.com/you/queue-lib.git",
      "version": "v1.0",
      "commit": "fedcba9876543210fedcba9876543210fedcba98",
      "signature": "RUR...=="
    }
  ]
}
```

The lock entry stores the resolved clone URL so restore works without the registry. `commit` is written automatically after each successful clone. When the install spec carried a `signature` (from a signed registry entry), it is persisted on the entry too, so restore can re-verify it. A library that is skipped because its directory already exists keeps its existing lock entry unchanged. Only `--force`, which re-clones the library, rewrites the entry with the new URL, ref, and commit, so `jaiph install <name>@v2` on an already-present lib does not adopt `v2` in the lockfile until you re-clone it with `--force`.

## `jaiph use`

Reinstall `jaiph` globally with the selected channel or version.

```text
jaiph use <version|nightly> [--force]
```

| Argument | Effect |
|---|---|
| `nightly` | Reinstalls from the rolling `nightly` prerelease. |
| `<version>` (e.g. `0.17.2`) | Reinstalls the release binary for tag `v<version>`. |
| `--force` | Install the standalone binary even when `jaiph` was installed from npm. |

When the running CLI came from an npm install (its real path is under a `node_modules/jaiph` directory or the npm global prefix), `jaiph use` does **not** download a standalone binary — that would shadow the npm-managed `jaiph` on `PATH`. It prints the matching `npm i -g jaiph@<version>` command and exits non-zero. Nightly builds are not on npm, so `jaiph use nightly` there only offers `--force`. Pass `--force`, or set `JAIPH_INSTALL_COMMAND`, to run the binary installer anyway.

Implementation: with no `JAIPH_INSTALL_COMMAND` override, `jaiph use` downloads the install script from `${JAIPH_SITE}/install` (default `https://jaiph.org`), verifies it against the published `${JAIPH_SITE}/install.sha256`, and only then runs it with `JAIPH_REPO_REF` set to `nightly` or `v<version>`. A mismatched or missing checksum fails closed rather than piping an unverified script to `bash`. Setting `JAIPH_INSTALL_COMMAND` overrides this with a verbatim command (forks, offline bundles, local scripts). The installer then downloads the matching per-platform binary plus `SHA256SUMS` (and its signature), verifies them, and replaces `~/.local/bin/jaiph` (or `JAIPH_BIN_DIR`).

## `jaiph mcp`
{: #jaiph-mcp}

Serve a file's defs as [MCP](https://modelcontextprotocol.io/) tools over stdio. No authentication — the parent MCP client is the only caller. For HTTP MCP with optional bearer/OIDC, use [`jaiph serve`](#jaiph-serve) (`POST /mcp`). See [MCP server in 30 seconds](mcp.md) for the recipe and client-registration steps.

```text
jaiph mcp [--workspace <dir>] [--env KEY[=VALUE]]... <file.jh>
```

`jaiph --mcp <file.jh>` is an equivalent alias, dispatched after `compile` in `src/cli/index.ts`.

| Flag | Argument | Effect |
|---|---|---|
| `--workspace` | `<dir>` | Workspace root for import resolution (default: auto-detected from the file's directory). A missing value or non-directory path aborts with a specific message. |
| `--env` | `KEY=VALUE` or `KEY` | Same per-key passthrough as `jaiph run --env` (same forms, validation, and reserved-key rejection), resolved once at startup and applied to **every** tool call for the server's lifetime. A bare `--env KEY` unset on the host aborts server startup with `E_ENV_MISSING`. |
| `-h`, `--help` | — | Print the subcommand usage and exit `0`. |

Flags that belong to another command (for example `--raw` or `--port`) are usage errors naming the owning command — never silently ignored. Precedence across layers is the shared execution-policy order: CLI flags > `JAIPH_*` env vars > module config metadata > defaults (see [Environment variables — Precedence](env-vars.md#precedence)).

### Startup and exit behavior

- Loads the module graph and runs `collectDiagnostics` (the same compile-time pass as `jaiph compile`). Any diagnostic prints `file:line:col CODE message` lines to **stderr** and exits `1`.
- A missing path, a non-`.jh` path, or a path that is not a file exits `1` with a message on stderr.
- On success the server runs until stdin closes or it receives `SIGINT` / `SIGTERM`. Shutdown is **drain-then-cancel**: stdin closing (or the first signal) stops accepting input and waits for in-flight calls to finish before cleaning up and exiting `0` — a draining call keeps its scripts until it settles. A **second** signal cancels the in-flight calls instead of waiting: each run's child process tree is terminated (`SIGINT`, then `SIGKILL` after a grace period), so no child process outlives the server; the killed calls settle with error results and the server still exits `0`.

### stdout invariant

From the moment the server starts, **stdout carries only newline-delimited JSON-RPC**. Every banner, warning, exclusion notice, reload message, and credential-pre-flight warning goes to **stderr**. Each outbound protocol message is a single atomic write of `JSON.stringify(msg) + "\n"`.

### Operator log (stderr)

`jaiph mcp` and `jaiph serve` write an **operator log to stderr only**. They never write it to the protocol channel, so MCP stdout stays JSON-RPC and HTTP response bodies stay API payloads. The operator log is **not** a logging framework, and Jaiph adds no winston, pino, or bunyan for it. It is a thin labelled writer that prints one line at a time to stderr and reuses the same level and color formatting as the `jaiph run` progress tree. Colors are used only when the stderr sink is a terminal and `NO_COLOR` is unset.

On every tool call or run the operator log writes two lines. The start line names the def and the run id, for example `jaiph mcp: Running <def> run_id=…`. The end line reports the terminal status, the exit code, the elapsed time, and the run dir when it is known, for example `jaiph mcp: Finished <def> status=ok exit=0 elapsed_ms=… rundir=…`. On `jaiph serve` both lines also carry `principal=` and `correlation=`.

Two environment variables change how much the operator log prints, both documented in [Environment variables](env-vars.md):

- `JAIPH_SERVER_LOG=debug` prints the servers' extra `debug` diagnostic lines.
- `JAIPH_SERVER_LOG_RUNS=1` mirrors each `log`, `logwarn`, and `logerr` event to the operator log. Each mirrored line is colored by level and carries `run_id=` and the same depth and async-branch subscript indent as the run tree. Mirroring is off by default, so an MCP host is not flooded and the tool-result text is not repeated. Mirrored lines go through the same credential redaction as the durable run journal, so a secret is never printed to stderr.

### Protocol subset

Newline-delimited JSON-RPC 2.0. Requests are handled concurrently (a long `tools/call` never stalls `ping` or further calls).

| Method | Behaviour |
|---|---|
| `initialize` | Replies with `protocolVersion`, `capabilities: {tools: {listChanged: true}}`, and `serverInfo: {name: "jaiph", title: "Jaiph", version}`. Echoes the client's `protocolVersion` if it is one of `2024-11-05`, `2025-03-26`, `2025-06-18`; otherwise replies with the newest of that set. |
| `ping` | Empty result. |
| `tools/list` | `{tools: [{name, description, inputSchema}]}` from the current tool set (re-read per request, so hot reload needs no cache invalidation). A def with a definite record return (`def f(): T`, `T` a record) also carries an `outputSchema`; see [MCP server — input and result](mcp.md#5-understand-the-input-and-result). |
| `tools/call` | Runs the def on the host. Result: `{content: [{type: "text", text}], isError}`. When the def returns a definite record, the result also carries `structuredContent` with the canonical record. When `params._meta.progressToken` is present, the run's `STEP_START` / `STEP_END` events stream as `notifications/progress` until the response is sent (see below). |
| `notifications/cancelled` | Cancels the matching in-flight `tools/call` (`params.requestId`): terminates the run's child process tree (SIGINT, then SIGKILL after a grace period); sends **no response** for that id, and keeps the server serving. A cancellation for an unknown or already-finished id is a no-op. |
| other notifications | Ignored (`notifications/initialized`, …); no response. |
| unknown request | JSON-RPC error `-32601`. |

The server emits `notifications/tools/list_changed` after a successful hot reload (only once `initialize` has happened).

When a `tools/call` carries a `progressToken`, the server also emits `notifications/progress` (`{progressToken, progress, message}`) for that call — one per step event, with a monotonically increasing `progress` counter and a `message` of `"<kind> <name>"` (no `total`, since a def's step count is not known up front). Notifications stop the instant the call's response is sent; a call without a `progressToken` emits none. See [MCP server in 30 seconds — Stream progress and cancel a long call](mcp.md#7-stream-progress-and-cancel-a-long-call).

### Error mapping

| Condition | Code |
|---|---|
| Invalid JSON | `-32700` (with `id: null`) |
| Non-object message | `-32600` |
| Unknown method | `-32601` |
| Unknown tool, a missing required argument, an untyped argument that is not a string, or an unexpected argument key | `-32602` (the call never starts) |
| Infrastructure crash while running a call | `-32603` (also logged to stderr) |
| **Type error** on a typed argument (fails the strict entry check) | *not* a protocol error — a normal result with `isError: true` and the `argument "<name>": …` message |
| **Def failure** | *not* a protocol error — a normal result with `isError: true` and a `run dir:` pointer |

### Exposure and naming

The tool surface is derived from the **entry file only** (imports are never exposed):

| Rule | Behaviour |
|---|---|
| `export def …` present | Exactly the exported defs are exposed. |
| No exports | No tools, plus a warning. |
| `main` | Exposed only when it is the sole export, named after the sanitized file basename (`.jh` stripped, non-`[A-Za-z0-9_-]` → `_`, truncated to 128; an empty result falls back to the literal `def`). Skipped when it is not the sole export, or when the sanitized name would collide with an already-exposed def. |

Tool descriptions come from the `#` comment lines directly above each def (shebang lines dropped, `#` prefix stripped); the fallback is `Run the "<name>" def from <basename>.` Within that comment block, a line of the form `# <param>: text`, where `<param>` is one of the def's parameters, becomes that parameter's `description` in the input schema (and the OpenAPI request schema) and is removed from the tool description; a `# word: text` line whose word names no parameter stays in the description. An untyped parameter is a required string in the input schema; a typed or optional parameter is described by the JSON Schema of its declared type (see [MCP server — input and result](mcp.md#5-understand-the-input-and-result)). At startup `jaiph mcp` and `jaiph serve` print one warning to stderr for each exported def with no description comment and for each parameter with no `# <param>: text` line; `jaiph run` derives no tools and prints no such warning.

### Execution and hot reload

- Tool calls execute on the host, the same as `jaiph run`. Run artifacts land under `.jaiph/runs/` exactly as for `jaiph run`. Concurrent calls each get their own run id and run directory. Two calls that change the same files can race.
- Source files in the module graph are watched (polling, ~750 ms). A valid edit re-derives tools and emits `notifications/tools/list_changed`; an edit that fails to compile keeps the previous tool set serving and logs diagnostics to stderr.
- Calls bind to the generation (emitted scripts + serialized graph) live when they start; a superseded generation's scripts dir survives until its last in-flight call settles, so a call spanning a reload still runs its remaining steps — the same lease model `jaiph serve` uses for HTTP runs.

## `jaiph serve`
{: #jaiph-serve}

Serve a file's defs as an HTTP API with a generated OpenAPI 3.1 document and an embedded Swagger UI. Same exposure rules and execution layer as `jaiph mcp`, over HTTP instead of stdio. See [Serve defs over HTTP](serve.md) for the recipe.

```text
jaiph serve [--host <addr>] [--port <n>] [--workspace <dir>] [--allow-anonymous] [--token-header <name>] [--env KEY[=VALUE]]... <file.jh>
```

| Flag | Argument | Effect |
|---|---|---|
| `--host` | `<addr>` | Listen address (default `127.0.0.1`). A non-loopback bind with no `JAIPH_SERVE_TOKEN` and no OIDC aborts startup unless `--allow-anonymous` is passed. |
| `--port` | `<n>` | Listen port (default `5247`). `0` picks a free port. |
| `--allow-anonymous` | — | Bind a non-loopback address with no authentication (Docker must listen on `0.0.0.0`). The default loopback bind is already open. Every caller is the `anonymous` principal with all capabilities over all runs. Prints a startup warning on a non-loopback bind. Ignored (no-op) when a token or OIDC is configured. Shared or network-exposed hosts should set `JAIPH_SERVE_TOKEN` or configure OIDC. |
| `--token-header` | `<name>` | Also accept `JAIPH_SERVE_TOKEN` as the whole value of this request header (no `Bearer ` prefix), for proxies that strip `Authorization`. Same as `JAIPH_SERVE_TOKEN_HEADER`; the flag wins. See the **Authentication** bullet below. |
| `--workspace` | `<dir>` | Workspace root for import resolution (default: auto-detected). |
| `--env` | `KEY=VALUE` or `KEY` | Same per-key passthrough as `jaiph run --env`, resolved once at startup and applied to every run for the server's lifetime. |
| `-h`, `--help` | — | Print the subcommand usage and exit `0`. |

Flags that belong to another command (for example `--raw` or `--target`) are usage errors naming the owning command — never silently ignored. Precedence across layers is the shared execution-policy order: CLI flags > `JAIPH_*` env vars > module config metadata > defaults (see [Environment variables — Precedence](env-vars.md#precedence)).

Startup mirrors `jaiph mcp`: graph load + `collectDiagnostics` (diagnostics to stderr, exit `1`), credential pre-flight as warnings, and a host-execution notice. A def whose REST name collides with a reserved top-level route (`runs`, `defs`, `mcp`, `healthz`, `docs`, `openapi.json`) aborts startup with an error naming the def and the route. The fixed route would otherwise shadow the def, so a `POST /runs` would reach the run list instead of the def. Rename the def to fix the collision. `jaiph mcp` has no routes, so it is unaffected. All logs go to stderr. Startup prints timed lines for module-graph load and run reconstruction (`… in Nms`), then a line with the listen URL, the `/docs` and `/mcp` URLs, and the exposed-def count, followed by an authentication-mode line and a memory-bounds line. Per-run operator lines (a start line `Running … run_id=` and an end line `Finished … status=… elapsed_ms=…`) and the optional log mirror follow the same stderr-only operator-log contract as `jaiph mcp`, and HTTP response bodies stay API payloads. See [Operator log (stderr)](#operator-log-stderr) above, and `JAIPH_SERVER_LOG` and `JAIPH_SERVER_LOG_RUNS` in [Environment variables](env-vars.md).

### Endpoints

The **Cap.** column names the capability an authenticated principal must hold to reach each endpoint. In static-token and open (loopback) mode the single principal holds every capability; in OIDC mode capabilities come from the token's OAuth scopes (`jaiph:invoke` / `jaiph:inspect` / `jaiph:cancel`) — see [Auth and limits](#auth-and-limits). `POST /mcp` (MCP Streamable HTTP) shares the same boundary: `tools/call` needs `invoke`, `tools/list` needs `inspect`. A principal that lacks the required capability gets a JSON-RPC `-32003` error carrying that request's id (not an HTTP `403`), and nothing runs. Over HTTP each `tools/call` is tracked independently, so two calls that reuse one client-chosen JSON-RPC id never affect each other. A `notifications/cancelled` requires `cancel` and acts only on an in-flight call the **same** principal started, matching the run-ownership rule, so a valid token with no stake in a run (ids are guessable) cannot cancel it. A notification that is unauthorized or names another principal's id is a no-op (still `202`), and hanging up an SSE `tools/call` cancels exactly that call.

| Method & path | Cap. | Behaviour |
|---|---|---|
| `GET /` | none | `302` → `/docs`. |
| `GET /healthz` | none | `200 {status, version, tools, in_flight}`. Always open and credential-free. |
| `GET /openapi.json` | none | OpenAPI 3.1 document, regenerated per request (hot reload needs no cache invalidation). `404` when `JAIPH_SERVE_EXPOSE_DOCS=false`. |
| `GET /docs` | none | Self-contained Swagger UI shell. The pinned `swagger-ui-dist` assets are embedded in the binary and served from same-origin `/docs/*` paths, so it needs no browser internet access. `404` when `JAIPH_SERVE_EXPOSE_DOCS=false`. |
| `GET /docs/swagger-ui-bundle.js`, `GET /docs/swagger-ui.css` | none | The embedded Swagger UI assets, each stamped with a `sha384` Subresource Integrity hash over the served bytes. `404` when `JAIPH_SERVE_EXPOSE_DOCS=false`. |
| `GET /defs` | `inspect` | `{defs: [{name, description, params, input_schema, output_schema?}]}`. `params` lists the parameter names. `input_schema` is the same object as the def's MCP `inputSchema` (each parameter's JSON Schema, `required`, `default`, and `# param:` descriptions). `output_schema` is the same object as its MCP `outputSchema`, and it is present only for a def with a definite record return. See [MCP — the input and result](mcp.md#5-understand-the-input-and-result) for how types map to JSON Schema. The response is the same when `JAIPH_SERVE_EXPOSE_DOCS=false`. |
| `POST /{name}` | `invoke` | Start a run. Default `202` + `Location: /runs/{id}`; `?wait=true` blocks for the terminal `200`. Send an `Idempotency-Key` header (scoped to the authenticated principal + def) to make retries safe: an identical repeat returns the original run (`200`, no second spawn); a reused key with different arguments is `409 E_IDEMPOTENCY_CONFLICT` and spawns nothing. |
| `GET /runs` | `inspect` | Runs started by this process **plus runs reconstructed from disk on restart**, newest first, scoped to the caller's own runs (all runs for a static/open principal). Paginated: `?limit` (default `100`, clamped to `1000`), `?offset` (default `0`). Response is `{runs, total, limit, offset}` and never unbounded. |
| `GET /runs/{id}` | `inspect` | The run object. `404` unknown (a run the principal does not own is indistinguishable from nonexistent). |
| `GET /runs/{id}/events` | `inspect` | The run's `run_summary.jsonl`. Default `application/x-ndjson` snapshot, streamed from disk (never buffered whole); `Accept: text/event-stream` replays then follows it live, closing with `event: end` when terminal. Both modes verify the journal's keyed integrity chain: the snapshot and an already-terminal SSE request return `409 E_TAMPERED` when it does not verify, and an SSE follow that turns terminal later closes with `event: error` (`E_TAMPERED`) — including when a line was delivered live and then truncated away before the run ended (see [Architecture — Keyed hash chain](architecture.md#hash-chain)). Served verbatim (already credential-redacted); raw capture files are never exposed. `404` unknown. |
| `GET /runs/{id}/artifacts` | `inspect` | `{artifacts: [{path, size, mtime}]}` for files published under the run's `artifacts/` (empty when none). `404` unknown. |
| `GET /runs/{id}/artifacts/{path}` | `inspect` | Download one published file (`application/octet-stream`), streamed with backpressure — never buffered whole, so an arbitrarily large file costs no server memory and a client disconnect closes the file. `Content-Disposition` names the file safely for any name: an ASCII `filename=` fallback (non-ASCII bytes, `"`, and `\` replaced by `_`) plus an RFC 5987 `filename*=UTF-8''…` carrying the real name, so a name like `报告.txt` or `a"b\c.txt` downloads with a valid header. Traversal-proof — `..`, absolute paths, and escaping symlinks are `404`; the file is opened once and streamed from that descriptor, so the final path component cannot be swapped for an escaping symlink between the check and the read. `413 E_ARTIFACT_TOO_LARGE` when the file exceeds `JAIPH_SERVE_MAX_ARTIFACT_BYTES`. |
| `POST /runs/{id}/cancel` | `cancel` | `202`; the run reaches `cancelled`. `409` if already terminal. |
| `DELETE /runs/{id}` | `cancel` | Remove a finished run and its run directory — artifacts and any nested runs' directories included — freeing its idempotency key. `204`. `409 E_RUN_ACTIVE` when the run is not terminal (nothing removed). `404` unknown. Symlinks inside the run dir are removed as links, never followed out of the runs tree. |

The run object is `{run_id, def, status, started_at, ended_at, exit_status, signal, result_text, result_json, run_dir, principal, correlation_id}` where `status` is `running` \| `succeeded` \| `failed` \| `cancelled` \| `interrupted`. `result_json` is the canonical record as a JSON object for a def with a definite record return (`def f(): T`, `T` a record), and `null` for other return types, a failed run, or text that did not parse as a JSON object; see [Serve defs over HTTP — discover and invoke a def](serve.md#2-discover-and-invoke-a-def). `principal` is the audit subject that created the run (`anonymous`/`operator` in open/static mode, the token `sub` or `client_id` in OIDC mode, namespaced by claim type as `sub:<sub>` / `client_id:<client_id>` so no OIDC subject can collide with another claim type or with the open/static sentinels — never a token) and `correlation_id` is the request id attached at create time; both are `null` when unset. `interrupted` is the terminal state a run is reconciled to after a process death caught it mid-flight — its outcome is unknown, so it is neither `succeeded` nor `failed`, but it is never reported as permanently `running`. **A def failure is not an HTTP error** — the run object reports `status: "failed"` with the same failure narrative `jaiph mcp` returns, over HTTP `200`/`202`. Errors use `{error: {code, message}}` with `400 E_BAD_ARGS`, `401 E_UNAUTHORIZED` (missing or invalid static token; in OIDC mode, a request with no bearer token, or a verified token that carries neither `sub` nor `client_id`), `401 E_TOKEN_EXPIRED` / `401 E_TOKEN_INVALID` (OIDC token expired, or bad audience/issuer/key/signature/algorithm), `403 E_FORBIDDEN` (principal lacks the required capability), `403 E_FORBIDDEN_ORIGIN` / `403 E_FORBIDDEN_HOST` (see [Cross-origin and Host validation](#cross-origin-and-host-validation)), `404 E_NOT_FOUND` (unknown run or def, or a malformed percent-encoded path segment such as `GET /runs/%zz` or `POST /%` — a plain `404`, never a `500`), `409 E_RUN_TERMINAL`, `409 E_RUN_ACTIVE` (a `DELETE /runs/{id}` on a run that is not terminal), `409 E_IDEMPOTENCY_CONFLICT` (idempotency key reused with different arguments), `409 E_TAMPERED` (the run's journal failed its keyed integrity chain), `413 E_BODY_TOO_LARGE` (1 MiB request-body cap), `413 E_ARTIFACT_TOO_LARGE` (artifact download over `JAIPH_SERVE_MAX_ARTIFACT_BYTES`), `415 E_UNSUPPORTED_MEDIA_TYPE` (a `POST /{name}` or `POST /mcp` without `Content-Type: application/json`, including a bodyless POST), `429 E_TOO_MANY_RUNS`, and `503 E_AUTH_UNAVAILABLE` (OIDC identity provider / JWKS unreachable).

Each run's public record is persisted beside its journal as `run.json` when it finishes, and reconstructed into the registry on startup — so `GET /runs`, `/runs/{id}`, `/events`, and `/artifacts` keep working for pre-restart terminal runs, and idempotency keys survive a restart. The server reconstructs only the runs it created, which it recognizes by the `run.json` it writes when a run finishes or by an ownership marker it drops while a run is still live. A plain [`jaiph run`](#jaiph-run) directory that shares the same runs root, or a run of a still live process, is never reconstructed, reconciled to `interrupted`, or listed. The retain cap from `JAIPH_SERVE_RETAIN_RUNS` applies while the server loads, so it reads back only the newest retained runs and startup memory stays bounded. `jaiph serve` is a **single-replica** service: the run registry, concurrency cap, and idempotency index are per-process and not shared across replicas — run two behind one load balancer and each has its own view. See [Serve — deployment topology](serve.md#deployment-topology).

### Auth and limits

- **Authentication** is off by default (same as `jaiph mcp` stdio). Two production modes sit on top of that (credentials come from the environment, never argv). **Static single-operator token:** `JAIPH_SERVE_TOKEN` is a shared secret required on every REST and `/mcp` request (`Authorization: Bearer <token>`, the scheme matched case-insensitively per RFC 7235, constant-time compared; a `JAIPH_SERVE_TOKEN` set to an empty string is a startup error, never silently open mode). Some proxies (hosted sandbox preview proxies, for example) strip `Authorization` before the request arrives. For those, `--token-header <name>` / `JAIPH_SERVE_TOKEN_HEADER` names one extra header that carries the token as its whole value. A request then authenticates when either `Authorization: Bearer <token>` or that header holds the token, both constant-time compared, on every authenticated route including `/mcp` and `/usage`. Unset (the default) changes nothing. The name must be a valid HTTP header name other than `Authorization`, `Cookie`, or `Host`, and setting it with OIDC or with no `JAIPH_SERVE_TOKEN` is a startup error. Its value is never logged or passed to runs. It is a fail-closed gate for **one operator** — no per-user identity, revocation, or per-action authorization; the operator holds every capability and sees every run — not multi-tenant authentication. **OIDC/JWT (multi-tenant):** set `JAIPH_SERVE_OIDC_ISSUER` + `JAIPH_SERVE_OIDC_AUDIENCE` (takes precedence over the static token; setting only one is a startup error) to verify bearer JWTs against the issuer's JWKS (discovered from `<issuer>/.well-known/openid-configuration` — a 10 s bounded fetch whose document `issuer` must equal the configured issuer and whose `jwks_uri` must be `https:` unless the issuer is loopback HTTP — or set `JAIPH_SERVE_OIDC_JWKS_URI`) with a maintained JWT library — signature, a required `exp` (a token with no expiry is rejected, never valid forever) plus `nbf`, `aud`, `iss`, `kid`, and an explicit allowlist of asymmetric signing algorithms (RSA, ECDSA, and EdDSA families; symmetric algorithms, `alg: none`, and `ES256K` are rejected). Each token is authorized by OAuth scopes: `jaiph:invoke` (run), `jaiph:inspect` (read defs/runs/events/artifacts, MCP `tools/list`), `jaiph:cancel` (cancel a run); a missing capability is `403 E_FORBIDDEN`, and a principal (the token `sub`, or `client_id` for `sub`-less machine tokens; a verified token with neither is `401 E_UNAUTHORIZED`) may inspect or cancel **only the runs it created**. The authenticated subject and the request's correlation id (`X-Correlation-Id` / `X-Request-Id` when the header matches `[A-Za-z0-9._:-]` and is at most 128 characters, else a generated UUID — a value carrying whitespace, `=`, or a newline is replaced so it cannot forge a `key=value` pair in an audit line) attach to run metadata, the invoke/cancel audit log lines, OTLP resource attributes, and Sentry tags — never a token or a claim value.
- With **no** authentication, every caller is the `anonymous` principal with all capabilities over all runs. Loopback starts in that mode with no flag. `--allow-anonymous` is only required to bind a non-loopback address without a token or OIDC, and then the server prints a startup warning. Shared or network-exposed hosts should set `JAIPH_SERVE_TOKEN` or configure OIDC.
- `JAIPH_SERVE_EXPOSE_DOCS` (default `true`) controls whether `/docs` and `/openapi.json` are served; set `false` (or `0`) to return `404` for both and hide the API surface. `/healthz` is always open and credential-free (liveness/readiness only — no tokens or sensitive detail).
- `JAIPH_SERVE_MAX_CONCURRENT` (default `4`) caps simultaneous runs; requests beyond it get `429`.
- `JAIPH_SERVE_MAX_ARTIFACT_BYTES` (default `0` = no cap) refuses artifact downloads larger than the limit with `413`. Downloads stream with backpressure regardless, so the default keeps server memory bounded no matter the file size; set a finite cap only to reject oversized downloads outright.
- Memory bounds keep a long-lived server from growing without limit: `JAIPH_SERVE_MAX_OUTPUT_BYTES` (default 1 MiB) caps collected stdout, stderr, log output, and the resident `result_text` per run (overflow dropped with a truncation marker); `JAIPH_SERVE_RETAIN_RUNS` (default `500`) and `JAIPH_SERVE_RETAIN_AGE_SEC` (default `86400`, `0` disables) bound how many completed runs stay in the in-memory registry, evicting the oldest terminal records first. **Active runs are never evicted**, and eviction drops only the in-memory record — durable `.jaiph/runs` journals and artifacts persist on disk and are the operator's to prune. See [Serve defs over HTTP](serve.md#9-bound-memory-over-a-long-lived-server).
- Execution and hot reload are identical to `jaiph mcp`; a superseded generation's scripts dir survives until its in-flight HTTP runs finish.

### Cross-origin and Host validation
{: #cross-origin-and-host-validation}

Every request is checked for a cross-origin `Origin` and a wrong `Host` before routing, so a web page on another origin cannot start a run or read `/runs`, events, or artifacts through a no-preflight `fetch`, and a DNS-rebinding name cannot reach the loopback server. The [MCP Streamable HTTP spec](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) requires this Origin validation.

- **Origin.** A request with no `Origin` header (curl, MCP clients) passes. A present `Origin` passes when it is the server's own origin (an `http://` origin on a bound loopback authority, or the exact bound `host:port` on a non-loopback bind) or is listed verbatim in `JAIPH_SERVE_ALLOWED_ORIGINS` (comma-separated); otherwise it is `403 E_FORBIDDEN_ORIGIN`. The same-origin Swagger UI therefore keeps working.
- **Host.** On a loopback bind the `Host` header must be `localhost`, `127.0.0.1`, or `[::1]` with the bound port, otherwise `403 E_FORBIDDEN_HOST`. On a non-loopback bind the check is skipped unless `JAIPH_SERVE_ALLOWED_HOSTS` (comma-separated `host:port`) is set, in which case the authority must be listed.
- **Content type.** `POST /{name}` and `POST /mcp` require `Content-Type: application/json` (parameters still allowed), including a bodyless POST; anything else is `415 E_UNSUPPORTED_MEDIA_TYPE`. A simple cross-origin request cannot set that content type, so this forces a preflight the origin check then blocks. `/healthz`, `/docs`, `/openapi.json`, and the embedded Swagger assets stay reachable same-origin.
- **Framing.** Every response from `/docs`, the two embedded Swagger UI assets, and `/openapi.json` carries `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`. Inside a frame, Swagger UI would run on the server's own origin and pass the Origin check, so a page on another site could click through it to start a run. These headers stop the browser from showing the docs pages inside a frame on any site. Opening `/docs` directly works as before. Other routes do not send these headers.

## Environment variables

See [Environment variables](env-vars.md) for the complete inventory. The variables most relevant to CLI behavior:

- `JAIPH_RUN_TIMEOUT` — parent-enforced wall-clock cap for a run.
- `JAIPH_NON_TTY_HEARTBEAT_FIRST_SEC`, `JAIPH_NON_TTY_HEARTBEAT_INTERVAL_MS` — non-TTY progress cadence.
- `JAIPH_RUNS_DIR`, `JAIPH_SOURCE_FILE` — run-layout inputs. `JAIPH_WORKSPACE` is runner-managed; set it with `--workspace`, not directly.
- `JAIPH_INSTALL_COMMAND`, `JAIPH_REGISTRY`, `JAIPH_SKILL_PATH` — install / init inputs.
- `NO_COLOR` — disable ANSI colour output.

## Live and durable contracts

- **Live contract** (runtime → CLI): `__JAIPH_EVENT__` JSON lines on **stderr** only. Hooks and the interactive progress tree consume this stream. Stdout carries plain script output forwarded as-is.
- **Durable contract**: `.jaiph/runs/...` + `run_summary.jsonl` + `.out` / `.err` step artifacts + optional `return_value.txt`. See [Architecture — Durable artifact layout](architecture.md#durable-artifact-layout).

`run_summary.jsonl` event types: `RUN_START`, `RUN_END`, `STEP_START`, `STEP_END`, `LOG`, `LOGERR`, `LOGWARN`, `INBOX_ENQUEUE`, `INBOX_DISPATCH_START`, `INBOX_DISPATCH_COMPLETE`, `PROMPT_START`, `PROMPT_END`. Every object carries `type`, `ts` (UTC), `run_id`, and `event_version` (currently `1`). Step events also carry `id`, `parent_id`, `seq`, `depth`. A [`fold` round](language.md#fold) or [comprehension element](language.md#comprehensions) step also carries `index`, its 0-based round or element position, so a tool can group a round's child steps. A `PROMPT_END` `status` is the backend's numeric exit status. See [Architecture — Contracts](architecture.md#contracts).

## File extension

`.jh` is the file extension for Jaiph source. Import resolution appends `.jh` when the path omits the extension. `*.test.jh` is the test-module convention recognised by `jaiph test` and file shorthand.

## Related

- [Configuration](configuration.md) — config keys, precedence, scoping.
- [Grammar](grammar.md) — syntax and validation catalog.
- [Language](language.md) — step semantics and step-output contract.
- [Environment variables](env-vars.md) — every variable Jaiph reads.
- [MCP server in 30 seconds](mcp.md) — exposing a file's exported defs to MCP clients via `jaiph mcp`.
