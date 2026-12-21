---
title: AI backends
permalink: /use-cases/ai-backends
description: >-
  Turn a typed Jaiph def into an HTTP API with jaiph serve: schema-checked agent answers, OpenAPI and Swagger, auth, a run record per request, and MCP.
diataxis: use-case
---

# AI backends

An AI backend is a service that your app calls for work that needs judgment, such as sorting a support ticket or drafting a reply. In Jaiph you write that work as a def with a typed input and a typed result. `jaiph serve` then turns the file into an HTTP API with an OpenAPI document, a Swagger UI, and a run record for every request.

## What you get

- **An API from a def.** Each exported def becomes an endpoint. Its parameter types become the request schema, and a record return type becomes the response schema.
- **Answers that match the schema.** The agent's answer is checked against the return type before it reaches your app. A wrong shape is a failed run with a reason, never a half-filled response.
- **A record of every request.** Each request is a run with its own directory. You can stream its events while it runs and download its files when it ends.
- **Ready to deploy.** A bearer token or OIDC for auth, a container image, a Kubernetes manifest, and OpenTelemetry traces.
- **MCP for free.** The same server also answers MCP at `/mcp`, so a coding agent can call the same defs as tools.

## The program

This def sorts a support ticket and drafts a first reply. The comment above it is the description that MCP clients see, and the `# ticket:` line describes the parameter in the request schema.

```jh
#!/usr/bin/env jaiph

type Triage = {
  category: "billing" | "bug" | "how-to" | "other",
  urgency: "low" | "normal" | "urgent",
  summary: string,
  reply: string,
}

# Sort one support ticket and draft a first reply.
# ticket: the customer's message, as plain text
export def triage(ticket: string): Triage {
  const t = prompt """
    You answer support tickets for an online shop.
    Sort this ticket, summarize it in one sentence,
    and draft a short, friendly first reply.

    ${ticket}
  """
  returns Triage
  return t
}
```

## Serve it

Save the program as `support.jh` and start the server:

```bash
jaiph serve ./support.jh
# jaiph serve: listening on http://127.0.0.1:5247 — API docs at /docs, MCP at /mcp (1 def(s))
```

Call the endpoint. With `?wait=true` the request blocks until the run ends, and `result_json` holds the checked record:

```bash
curl -s -X POST 'http://127.0.0.1:5247/triage?wait=true' \
  -H 'content-type: application/json' \
  -d '{"ticket": "I was charged twice for order 1234."}' | jq '.status, .result_json'
```

```json
"succeeded"
{
  "category": "billing",
  "urgency": "normal",
  "summary": "The customer was charged twice for order 1234.",
  "reply": "Sorry about that! We will refund the second charge today."
}
```

The wording of `summary` and `reply` comes from the agent and changes from run to run. The shape does not. Open `http://127.0.0.1:5247/docs` to try the endpoint from a form. Without `?wait=true` the server answers `202` at once, and your app reads the run later. [Serve defs over HTTP](serve.md) covers both styles, event streams, and downloads.

## Test it

A test checks the def with a mocked agent answer, so it runs in CI without an API key:

```jh
import "support.jh" as s

test "returns a typed triage" {
  mock prompt "{\"category\": \"billing\", \"urgency\": \"normal\", \"summary\": \"Charged twice.\", \"reply\": \"Sorry! We are refunding the second charge.\"}"
  const t = s.triage("I was charged twice for order 1234")
  const c = t.category
  expect_equal c "billing"
}
```

## Before you expose it

An exposed def runs with the server's permissions, so treat the server like any other service that runs code:

- **Turn on auth.** Set `JAIPH_SERVE_TOKEN`, or configure OIDC. Auth is off by default, which is only safe on `127.0.0.1`.
- **Put TLS in front.** `jaiph serve` speaks plain HTTP. Terminate TLS at a proxy or an ingress.
- **Run one replica.** The server keeps its run registry in the process. Give it more resources instead of more copies.
- **Isolate it.** Jaiph is not a sandbox. Run the server in a container or a pod.

[Authenticate and authorize](serve.md#7-authenticate-and-authorize) lists the auth modes.

## Ship it

- [Deploy jaiph](deploy.md) runs the server from the published image, in Docker or on Kubernetes, with a hardened manifest.
- [Export traces](observability.md) sends one OpenTelemetry trace per run to your collector.
- [Environment variables](env-vars.md) lists every `JAIPH_SERVE_*` setting, including the memory limits.

## Go further

- [Serve defs over HTTP](serve.md) is the full guide to the API.
- [MCP server in 30 seconds](mcp.md) exposes the same file to a coding agent over stdio.
- [Typed parameters](language.md#typed-parameters) covers optional and default values in a request.
- [Agentic pipelines](use-case-agentic-pipelines.md) shows how to serve a multi-stage job in the same way.
