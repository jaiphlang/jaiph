---
title: MCP server in 30 seconds
permalink: /how-to/mcp
diataxis: how-to
---

# MCP server in 30 seconds

This guide turns a `.jh` file into an [MCP](https://modelcontextprotocol.io/) server, so that an MCP client such as Claude Code, Claude Desktop, or Cursor can call the file's exported defs as tools. `jaiph mcp ./tools.jh` checks and runs the file the same way [`jaiph run`](cli.md#jaiph-run) does and writes the same files under `.jaiph/runs/`. You don't need an SDK or a build step. To offer the same tools over the network, see [Serve defs over HTTP](serve.md).

## Prerequisites

- A `.jh` file with at least one exported def.
- Agent credentials for any exposed def that uses `prompt` — see [Authenticate agent backends](agent-auth.md).

## 1. Serve a file over stdio

```bash
jaiph mcp ./tools.jh
```

The server speaks newline-delimited JSON-RPC 2.0 over stdio and runs until stdin closes or it receives `SIGINT`/`SIGTERM`. There is no authentication — the parent MCP client is the only caller. stdout carries only protocol JSON; every banner, warning, and compile diagnostic goes to stderr, and a compile error exits `1` with nothing on stdout. For `--workspace`, `--env`, exit behavior, and error codes, see [the `jaiph mcp` reference](cli.md#jaiph-mcp).

## 2. Register the server with a client

```bash
claude mcp add mytools -- jaiph mcp ./tools.jh
```

Clients that configure MCP servers with JSON (Claude Desktop, Cursor) use the same command and arguments:

```json
{
  "mcpServers": {
    "mytools": { "command": "jaiph", "args": ["mcp", "./tools.jh"] }
  }
}
```

The client sends `initialize`, then `tools/list`, then `tools/call`; the server needs no other configuration.

## 3. Choose which defs are exposed

Jaiph derives tools from the entry file's exported defs; see [the `jaiph mcp` reference](cli.md#jaiph-mcp) for the exposure rules and how a tool name is formed.

## 4. Write tool descriptions as comments

A tool's description comes from the `#` comment lines directly above the def, and a `# <param>: text` line inside that block documents that parameter; see [the `jaiph mcp` reference](cli.md#jaiph-mcp) for how those comments are parsed, the fallback when none exist, and the startup warnings for undocumented defs and parameters.

## 5. Understand the input and result

An untyped parameter is a required string. A [typed parameter](language.md#typed-parameters) is advertised in the tool's `inputSchema` with the JSON Schema of its declared type — `string` / `number` / `boolean` map to `{ "type": … }`, an enum to a string with an `enum` list, `[T]` to an array, and a record to an object with `properties`, its non-optional fields in `required`, and `additionalProperties: false` (named types are expanded inline, no `$ref`). An **optional parameter** (`name: T?`) is left out of the top-level `required`, so it may be omitted. A **defaulted parameter** ([`name: T = default`](language.md#typed-parameters)) is likewise left out of `required` and carries its default value as a JSON Schema `"default"` in the property; a `tools/call` that omits it takes the default at the run. A `tools/call` passes a typed parameter as a JSON value of that shape (an object, array, number, or boolean), or, for compatibility, as a string holding that JSON; both go through the same strict entry check, so a type error fails the call with an `isError` result carrying `argument "<name>": …` (not a protocol error).

A successful `tools/call` returns the def's `return` value as a text block from a durable run under `.jaiph/runs/`. A def with a **definite record return** (`def f(): T`, where `T` is a record) additionally advertises an `outputSchema` in `tools/list`, and its result carries `structuredContent` (the canonical record) alongside a text block with the same canonical JSON. Other return types — scalars, arrays, and `: T?` — stay text-only, because MCP requires `outputSchema` to be an object. See [the `jaiph mcp` reference](cli.md#jaiph-mcp) for failure results and error codes.

## 6. Stream progress and cancel {#7-stream-progress-and-cancel-a-long-call}

Pass a `progressToken` in the call's `params._meta` for per-step `notifications/progress`, and send `notifications/cancelled` to abandon a call; see [the `jaiph mcp` reference](cli.md#jaiph-mcp) for the frame contents and cancellation behavior. Over HTTP (`POST /mcp`) a `notifications/cancelled` is additionally scoped to the caller; see [serve endpoints](cli.md#endpoints).

## 7. Hot reload and shutdown

The server hot-reloads the module graph on save and drains in-flight calls on shutdown; see [the `jaiph mcp` reference](cli.md#jaiph-mcp) for the reload and shutdown contract.

## Verification

With the server running, a scripted stdio session drives the full handshake. Every stdout line is a JSON-RPC message:

```bash
printf '%s\n' \
 '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}' \
 '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
 '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
 '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"deploy","arguments":{"environment":"staging"}}}' \
 | jaiph mcp ./tools.jh
```

You should see three responses on stdout: the `initialize` result, the `tools/list` array with your comment-derived descriptions, and the `tools/call` result carrying the def's return value. Startup and warning lines appear only on stderr.

## Related

- [CLI reference for `jaiph mcp`](cli.md#jaiph-mcp): flags, exit behavior, and error codes.
- [Serve defs over HTTP](serve.md): the network transport at `POST /mcp`.
- [Authenticate agent backends](agent-auth.md): host credentials for defs that use `prompt`.
- [Save artifacts](artifacts.md): the `.jaiph/runs/` layout every call writes to.
