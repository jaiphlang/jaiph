# ![Jaiph](docs/logo.png)

[jaiph.org](https://jaiph.org) · Use cases: [Coding loops](docs/use-case-coding-loops.md), [Agentic pipelines](docs/use-case-agentic-pipelines.md), [AI backends](docs/use-case-ai-backends.md) · [Your first run](docs/first-run.md) · [Your first agent run](docs/first-agent-run.md) · [Install & switch versions](docs/setup.md) · [Agent Skill](https://raw.githubusercontent.com/jaiphlang/jaiph/refs/heads/main/docs/jaiph-skill.md) · [Architecture](docs/architecture.md) · [CLI](docs/cli.md) · [Contributing](docs/contributing.md)

> **Docs note:** The Jaiph documentation site follows the [Diátaxis](https://diataxis.fr/) framework, with a Use cases section in front. Use cases: [Coding loops](docs/use-case-coding-loops.md), [Agentic pipelines](docs/use-case-agentic-pipelines.md), [AI backends](docs/use-case-ai-backends.md). Tutorials: [Your first run](docs/first-run.md), [Your first agent run](docs/first-agent-run.md). How-to: [Install & switch versions](docs/setup.md), [Authenticate agent backends](docs/agent-auth.md), [Configure backend & model](docs/configure-backend.md), [Add a hook](docs/hooks.md), [Use & publish a library](docs/libraries.md), [Save artifacts](docs/artifacts.md), [Write & run tests](docs/testing.md), [MCP server in 30 seconds](docs/mcp.md), [Serve defs over HTTP](docs/serve.md), [Export traces to an OTLP collector](docs/observability.md), [Deploy jaiph](docs/deploy.md). Reference: [CLI](docs/cli.md), [Configuration](docs/configuration.md), [Grammar](docs/grammar.md), [Language](docs/language.md), [Environment variables](docs/env-vars.md). Explanation: [Why Jaiph](docs/why-jaiph.md), [Architecture](docs/architecture.md), [Inbox & Dispatch](docs/inbox.md), [Async Handles](docs/spec-async-handles.md). Contributor: [Contributing](docs/contributing.md), [Agent Skill](https://raw.githubusercontent.com/jaiphlang/jaiph/refs/heads/main/docs/jaiph-skill.md).

---

**Open Source · Powerful · Friendly**

[![CI](https://github.com/jaiphlang/jaiph/actions/workflows/ci.yml/badge.svg)](https://github.com/jaiphlang/jaiph/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/jaiph)](https://www.npmjs.com/package/jaiph)

## What is Jaiph?

**Jaiph** is a small language and a runtime for jobs that mix AI agents with ordinary scripts in Bash, Python, Node, or another language. When you give an agent a job with several steps, the agent decides the steps again on every run. In Jaiph you write the steps in a **`.jh`** file: a `script` does the exact work, a `prompt` calls an agent where a step needs judgment, and a `def` puts the steps in order. Jaiph runs the steps, saves what each step printed, and stops with a clear error when a step fails.

`jaiph graph` draws the steps of a file as a flowchart without running anything ([Execution flow](docs/execution-flow.md)). The CLI checks the whole file before it runs the first step.

> [!WARNING]
> Jaiph is still in an early stage. Expect breaking changes.

## Features

- **Defs** — Compose `prompt`, bare calls, channel sends, conditionals, `async` calls with implicit join, `catch`, and repair-and-retry `recover`. `jaiph run` enters at `export def main`.
- **Scripts** — **`script`** steps run bash or polyglot code as subprocesses.
- **Agents** — Backends include Claude (the default), Cursor, Codex (HTTP), or a custom `agent.command`.
- **Testing** — `*.test.jh` files run in-process (`jaiph test`) with mocks and `expect_*` assertions ([Write & run tests](docs/testing.md)).
- **Safety and inspectability** — live **`__JAIPH_EVENT__`** on stderr and durable **`.jaiph/runs/`** artifacts ([Architecture](docs/architecture.md)). Isolation of the process from the rest of the machine is an outer concern: wrap `jaiph` in your own container, pod, or CI runner if you want a sandbox ([Deploy jaiph](docs/deploy.md)).
- **Tooling** — `jaiph compile`, `jaiph format`, `jaiph install` / `.jaiph/libs/` ([Use & publish a library](docs/libraries.md)), and optional `hooks.json` ([CLI](docs/cli.md), [Add a hook](docs/hooks.md)).
- **MCP server** — `jaiph mcp ./tools.jh` serves a file's exported defs as [MCP](https://modelcontextprotocol.io/) tools over stdio, so any MCP client (Claude Code, Cursor) can call tested Jaiph defs as tools ([MCP server in 30 seconds](docs/mcp.md)).
- **HTTP API** — `jaiph serve ./tools.jh` serves the same defs over HTTP with a generated OpenAPI 3.1 document and a browser Swagger UI at `/docs`, so any HTTP client (CI, Kubernetes, another service) can invoke them and inspect runs. Production auth is either a static single-operator bearer token or OIDC/JWT with per-user identity and `invoke` / `inspect` / `cancel` scope authorization, and every run is audit-attributed to its principal and correlation id ([Serve defs over HTTP](docs/serve.md)).
- **OpenTelemetry** — set the standard `OTEL_EXPORTER_OTLP_ENDPOINT` and each run exports one span tree (run → steps → prompts) to any OTLP collector — Grafana Tempo, Honeycomb, Datadog. Host-side, end-of-run, credential-redacted, zero new dependencies, never load-bearing ([Export traces to an OTLP collector](docs/observability.md)).
- **Sentry error reporting** — set the standard `SENTRY_DSN` and every failed run (nonzero exit or a signal) is pushed to Sentry as one error event — def, failing step, a redacted output excerpt, and a run-dir pointer — so operators get alerting and grouping without scraping run dirs. Host-side, redacted, zero new dependencies, never load-bearing; successful runs send nothing ([Report failed runs to Sentry](docs/observability.md#report-failed-runs-to-sentry)).

## Core components

- **CLI** (`src/cli`) — `jaiph run` / `test` / `compile` / `graph` / `definition` / `lsp` / `format` / `init` / `install` / `use` / `mcp` / `serve`; prepares scripts, spawns the def runner (or in-process test runner), parses `__JAIPH_EVENT__` on stderr, runs hooks on `jaiph run` only.
- **Parser** (`src/parser.ts`, `src/parse/*`) — `.jh` / `.test.jh` → AST.
- **Validator** (`src/transpile/validate.ts`) — imports and symbol references at compile time.
- **Transpiler** (`src/transpile/*`) — emits atomic `script` files under `scripts/` only (no def-level shell).
- **Node runtime** (`src/runtime/kernel/node-workflow-runtime.ts`, `graph.ts`) — interprets the AST; `buildRuntimeGraph(graph)` consumes the `ModuleGraph` produced by `loadModuleGraph` (no filesystem reads).
- **Node test runner** (`src/runtime/kernel/node-test-runner.ts`) — `*.test.jh` blocks with mocks.
- **JS kernel** (`src/runtime/kernel/`) — prompts, managed scripts, `__JAIPH_EVENT__`, inbox, mocks.
Diagrams, runtime contracts, on-disk artifact layout, and distribution: **[Architecture](docs/architecture.md)**. Test layers and E2E policy: **[Contributing](docs/contributing.md)**.

## Quick try

Run a sample program without installing anything first:

```bash
curl -fsSL https://jaiph.org/run | bash -s '
export def main() {
  const response = prompt "Say: Hello I'\''m [model name]!"
  log response
}'
```

Requires `curl` and the [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) CLI (the default backend), logged in or with `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` set. The script installs Jaiph automatically if needed.

## Install

```bash
curl -fsSL https://jaiph.org/install | bash
```

On Windows, install with PowerShell instead (installs `jaiph-windows-x64.exe` to `%LOCALAPPDATA%\jaiph\bin`):

```powershell
irm https://jaiph.org/install.ps1 | iex
```

Or, if you already run Node 20+, install the same CLI from npm (a second channel; the curl / PowerShell binary is recommended and needs no Node):

```bash
npm install -g jaiph   # or: npx jaiph --version
```

If you install both ways, `which -a jaiph` shows every copy on `PATH` (the first wins). See [Install & switch versions](docs/setup.md) for the two-installs note and details.

In GitHub Actions, install a pinned CLI with the [`setup-jaiph`](actions/setup-jaiph/) composite action (same release binaries, no Node required on the runner):

```yaml
- uses: jaiphlang/jaiph/actions/setup-jaiph@v0.17.2
  with:
    version: 0.17.2        # semver, a release tag, or 'nightly'
- run: jaiph --version     # jaiph is now on PATH for later steps
```

Verify: `jaiph --version`. Switch versions: `jaiph use nightly` or `jaiph use 0.17.2`.

Releases ship a `SHA256SUMS` file plus a detached [minisign](https://jedisct1.github.io/minisign/) signature (`SHA256SUMS.minisig`). The installer verifies the checksum and requires a valid signature. A missing `minisign` aborts the install on every host, including CI, rather than degrading to checksum-only. The `setup-jaiph` action installs `minisign` on the runner so CI installs stay signed. For a deliberate checksum-only install, set `JAIPH_ALLOW_UNSIGNED=1`. See [Verify the release signature](docs/setup.md#verify-the-release-signature).

Initialize a project (optional): `jaiph init` writes `.jaiph/` with a bootstrap file, gitignore entries for runs/tmp, and **`SKILL.md`**. The skill text comes from `JAIPH_SKILL_PATH` or your `jaiph` installation, never from the repository you run it in. See [CLI — `jaiph init`](docs/cli.md#jaiph-init) for the lookup order. Canonical skill text for agents: `https://raw.githubusercontent.com/jaiphlang/jaiph/refs/heads/main/docs/jaiph-skill.md`.

## Usage

- Run `export def main`: `jaiph run path/to/main.jh [args...]` or `./main.jh [args...]` with a `#!/usr/bin/env jaiph` shebang.
- Run tests: `jaiph test` (workspace), `jaiph test ./dir`, or `jaiph test path.test.jh`.
- Validate without executing: `jaiph compile …` (runs the same compile-time validation as `jaiph run`, but collects every error at once instead of stopping at the first; no `scripts/` emission — see [Architecture](docs/architecture.md)).
- Format sources: `jaiph format …` / `jaiph format --check …`.

Full flags and environment variables: [CLI](docs/cli.md), [Environment variables](docs/env-vars.md). New here? Start with [Your first run](docs/first-run.md).

## Example

```jaiph
#!/usr/bin/env jaiph

script check_deps = 'test -f "package.json"'

def deps_exist() {
  check_deps() catch (err) {
    fail "Missing package.json"
  }
}

export def main(task) {
  deps_exist()
  const ts = 'date +%s'()
  prompt "Build the application: ${task}"
}
```

```bash
./main.jh "add user authentication"
```

For the full language reference, see [Grammar](docs/grammar.md) and [Language](docs/language.md). For install, libraries, hooks, testing, and artifacts, see the How-to quadrant: [Install & switch versions](docs/setup.md), [Use & publish a library](docs/libraries.md), [Add a hook](docs/hooks.md), [Write & run tests](docs/testing.md), [Save artifacts](docs/artifacts.md). New to Jaiph? Start with the tutorials: [Your first run](docs/first-run.md) and [Your first agent run](docs/first-agent-run.md). Or visit [jaiph.org](https://jaiph.org).

## Start here

- **AI agent** who wants to work in a predictable, structured way? Read the [Agent Skill](https://raw.githubusercontent.com/jaiphlang/jaiph/refs/heads/main/docs/jaiph-skill.md) — it teaches you how to author Jaiph programs and makes your behavior verifiable and auditable.
- **Human** who manages agents and wants reliable, repeatable automation? See the [Samples](https://github.com/jaiphlang/jaiph/tree/main/examples) and [Your first run](docs/first-run.md).
- **Contributor** who wants to improve Jaiph itself? See [Contributing](docs/contributing.md).

## Contributing

See [Contributing](docs/contributing.md) for branch strategy, pull requests, the test layers, and code style. Use [GitHub Issues](https://github.com/jaiphlang/jaiph/issues) for bugs and feature discussion.

## License

[Apache License 2.0](LICENSE).
