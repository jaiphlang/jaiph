---
title: Serve defs over HTTP
permalink: /how-to/serve
diataxis: how-to
---

# Serve defs over HTTP

This guide turns a `.jh` file into an HTTP API. `jaiph serve ./tools.jh` exposes the file's defs as endpoints, publishes an [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0) document, and serves a Swagger UI. Any HTTP client, such as a CI job, another service, or a browser, can then call the defs and look at their runs. The server checks and runs the file the same way [`jaiph run`](cli.md#jaiph-run) does, and it writes the same files under `.jaiph/runs/`. It follows the same rules as [`jaiph mcp`](mcp.md) for which defs it exposes. `jaiph mcp` talks to one parent process over stdio, and `jaiph serve` is reached over the network. For a complete example, from program to deploy, see [AI backends](use-case-ai-backends.md).

> **Security.** An exposed def is arbitrary shell that anyone who can reach the port can run. Auth is off by default on loopback (same as `jaiph mcp` stdio). Set a token or OIDC for anything beyond a single operator, pass `--allow-anonymous` only when you must bind off-loopback without auth, front the server with a TLS-terminating reverse proxy (step 7), and treat the run directory as sensitive. Requests from another browser origin (and wrong-`Host` DNS-rebinding requests) are rejected; see [the `jaiph serve` reference](cli.md#cross-origin-and-host-validation).

## Prerequisites

- A `.jh` file with at least one exported def.
- Agent credentials for any exposed def that uses `prompt` — see [Authenticate agent backends](agent-auth.md).

## 1. Start the server

```bash
jaiph serve ./tools.jh
# jaiph serve: listening on http://127.0.0.1:5247 — API docs at /docs, MCP at /mcp (2 def(s))
```

The defaults are `--host 127.0.0.1` and `--port 5247`; all logs go to stderr. Startup validates the file exactly like `jaiph mcp`, and a compile error exits `1`. For every flag and endpoint, see [the `jaiph serve` reference](cli.md#jaiph-serve).

## 2. Discover and invoke a def

`POST /{name}` starts a run from a JSON object of the def's parameters. A [typed parameter](language.md#typed-parameters) is described in the OpenAPI request body by the JSON Schema of its declared type (the same mapping [MCP uses](mcp.md#5-understand-the-input-and-result)), and an **optional parameter** (`name: T?`) is left out of the body's `required` list so it may be omitted. A **defaulted parameter** ([`name: T = default`](language.md#typed-parameters)) is likewise left out of `required` and carries its default value as a JSON Schema `"default"` in the request body; omitting it takes the default at the run. A typed parameter is sent as a JSON value of that shape, or as a string holding that JSON; both go through the same strict entry check, so a bad body is a `400` with `argument "<name>": …`. An argument value the operating system cannot pass to the run on the command line is refused the same way, before any run is started: a value containing a NUL byte, or one whose canonical form exceeds **65536 bytes** (64 KiB, safely under Linux's 128 KiB per-argument limit), is a `400` with `argument "<name>": …`. The value `__JAIPH_ARG_ABSENT__` is also refused this way. Jaiph reserves that string to mark an omitted argument when it starts the run, so a client can't send it as data. MCP `tools/call` (both [`jaiph mcp`](mcp.md) and `POST /mcp`) applies the identical rule and answers a tool error. To learn each def's parameter and result schemas without the OpenAPI document (for example when `JAIPH_SERVE_EXPOSE_DOCS=false`), read `input_schema` and `output_schema` from `GET /defs`. See [the `jaiph serve` reference](cli.md#jaiph-serve) for the full endpoint list, their capabilities, and the run resource:

```bash
# Async: 202 + a Location header pointing at the run resource.
curl -si -X POST http://127.0.0.1:5247/greet -H 'content-type: application/json' -d '{"name":"world"}'

# Synchronous: block until the run is terminal, then return the final object.
curl -s -X POST 'http://127.0.0.1:5247/greet?wait=true' -H 'content-type: application/json' -d '{"name":"world"}' | jq
```

The run object's `result_text` is the same content an MCP client sees — the def's `return` value or its credential-redacted failure narrative (see [Architecture — Secret redaction](architecture.md#secret-redaction)). For a def with a definite record return (`def f(): T`, `T` a record), the run object also carries `result_json`: the canonical record as a JSON value (`null` for other return types or a failed run), the serve counterpart of MCP's [`structuredContent`](mcp.md#5-understand-the-input-and-result). A def failure is not an HTTP error: a failed run comes back `200`/`202` with `status: "failed"`.

## 3. Watch a run and download artifacts

`GET /runs/{id}/events` streams the run's durable journal (`run_summary.jsonl`) as a one-shot snapshot or, with `accept: text/event-stream`, as live Server-Sent Events; a def's published [artifacts](artifacts.md) stream from `GET /runs/{id}/artifacts`. Once you have copied a finished run out, `DELETE /runs/{id}` removes it and its directory so a long-lived worker's disk does not fill up. See [the `jaiph serve` reference](cli.md#jaiph-serve) for the streaming, journal-integrity, path-traversal, and deletion contract. The server does not report the agent credential's plan usage. A worker that needs that number reads it in a workflow with the stdlib `usage.jh`.

```bash
curl -sN -H 'accept: text/event-stream' http://127.0.0.1:5247/runs/$ID/events
```

## 4. Use the Swagger UI

Open `http://127.0.0.1:5247/docs` for a live form for every def; the root `/` redirects there. The pinned `swagger-ui-dist` assets are embedded in the binary and served same-origin with Subresource Integrity hashes, so `/docs` renders on an air-gapped network with no third-party fetch. The docs pages refuse to be shown inside a frame, so a page on another site cannot embed the Swagger UI and click through it. See [the framing headers](cli.md#cross-origin-and-host-validation) for details. When a token is set, paste it into the Authorize box.

## 5. Authenticate and authorize {#7-authenticate-and-authorize}

Credentials come from the environment, never argv. The default is no auth. `jaiph serve` also supports a static token, OIDC/JWT, and `--allow-anonymous` to bind off-loopback without a token; see [the `jaiph serve` reference](cli.md#jaiph-serve) for the auth modes, scopes, and open endpoints, and [Environment variables](env-vars.md) for every name. If a proxy in front of the server removes the `Authorization` header, `--token-header <name>` lets clients send the token in another header.

```bash
JAIPH_SERVE_TOKEN=secret jaiph serve --host 0.0.0.0 --port 8080 ./tools.jh
curl -s http://host:8080/defs -H 'authorization: Bearer secret' | jq
```

## 6. Connect an MCP client over HTTP

The same process speaks MCP [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) at `POST /mcp`, the network sibling of [`jaiph mcp`](mcp.md) with the same exposure rules, run registry, hot reload, and the same auth as REST (off by default; bearer when a token or OIDC is set). One JSON-RPC message per POST; a request returns a single `application/json` reply and a notification returns `202`. Send `Accept: text/event-stream` on a `tools/call` with a `params._meta.progressToken` to receive [the same progress frames as stdio](mcp.md#7-stream-progress-and-cancel-a-long-call), followed by the result.

```bash
curl -s -X POST http://127.0.0.1:5247/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"greet","arguments":{"name":"world"}}}'
```

## 7. Deploy behind a proxy {#deployment-topology}

`jaiph serve` is a single-replica service: its run registry, concurrency cap, and idempotency index are per-process, so pin `replicas: 1` and scale vertically (see the [Kubernetes manifest](deploy.md#kubernetes)). It rebuilds the registry from `JAIPH_RUNS_DIR` on startup, so a restart keeps terminal runs and their `Idempotency-Key` mappings; point that directory at a durable volume. It speaks plain HTTP and holds long-lived streams, so front it with a proxy that disables response buffering on `/runs/*/events` and `/mcp`, raises read timeouts above the slowest def, terminates TLS, and forwards `Authorization` unchanged. Memory over a long-lived server is bounded by the `JAIPH_SERVE_*` output, retention, and concurrency caps in [Environment variables](env-vars.md). Execution follows [`jaiph run`](cli.md#jaiph-run): every run executes on the host, so wrap it in a container for isolation (see [Deploy jaiph](deploy.md)).
{:#9-bound-memory-over-a-long-lived-server}

## Verification

```bash
# Health probe answers, unauthenticated.
curl -s http://127.0.0.1:5247/healthz | jq -e '.status == "ok"'

# A synchronous run round-trips its return value with a durable run dir.
curl -s -X POST 'http://127.0.0.1:5247/greet?wait=true' -H 'content-type: application/json' -d '{"name":"ok"}' | jq -e '.status == "succeeded" and (.run_dir | length > 0)'

# The run listing is bounded: a hostile limit is clamped to at most 1000 records.
curl -s 'http://127.0.0.1:5247/runs?limit=100000' | jq -e '.limit == 1000 and (.runs | length) <= 1000'
```

Each `jq -e` check exits `0` when the contract holds; `run_dir` points at the run's directory under `.jaiph/runs/…/`.

## Related

- [CLI reference for `jaiph serve`](cli.md#jaiph-serve): the flag and endpoint reference.
- [MCP server in 30 seconds](mcp.md): the stdio sibling with the same exposure rules.
- [Deploy jaiph](deploy.md): wrap jaiph in an image or pod for outer isolation.
- [Environment variables](env-vars.md): the `JAIPH_SERVE_*` tokens and memory bounds.
