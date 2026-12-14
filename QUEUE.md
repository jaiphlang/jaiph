# Jaiph Improvement Queue (Hard Rewrite Track)

This file is a generated view. Do not edit it. Do not agent-edit it.
Use the product-owner defs (`propose_task`, `update_task`, `pick_task`,
`report_completed_task`, `task_details`) via `jaiph serve` / MCP.

Process rules:

1. `pick_task` prefers the first `#dev-ready` task that is not `#in-progress`.
   The product owner may claim a later available task instead.
2. The first `##` section is the preferred next task in this view.
3. `#dev-ready` means ready to implement. `#in-progress` means claimed
   by `pick_task` or by the engineer workflow.
4. Queue changes go through `.jaiph/libs/jaiphlang/queue.py` only: the
   product-owner defs, or the engineer, architect-review and security-review
   workflows. Never by editing this file.
5. Every task must be standalone: no hidden assumptions, no "read prior task".
6. Hard rewrite semantics: breaking changes are allowed unless a task says otherwise.
7. Acceptance criteria are non-negotiable. A task is not done until every
   acceptance bullet is verified by a test that fails when the contract is violated.

## `jaiph serve` accepts its static token in a configurable header #dev-ready

Context: jaiph-factory runs `jaiph serve` inside hosted sandboxes (Temps). Temps' public preview proxy removes the `Authorization` header before the request reaches the sandbox, so the static `JAIPH_SERVE_TOKEN` cannot arrive as `Authorization: Bearer`. jaiph-factory currently works around this with a small auth proxy in its worker image that takes `X-Jaiph-Token` and re-adds `Authorization`. This task removes the need for that proxy.

### Required behavior

- A new setting `JAIPH_SERVE_TOKEN_HEADER` (env) and `--token-header <name>` (flag) names one extra request header that carries the static token as its whole value (no `Bearer ` prefix). Default: unset, which keeps today's behavior exactly.
- When set, a request authenticates if either `Authorization: Bearer <token>` or that header holds the token. The comparison is constant-time, as for Authorization today (`ctx.auth.authenticate` in src/cli/serve/routes.ts).
- It applies to the static-token mode only. With OIDC, or with no token configured, setting it is a startup error with one clear sentence.
- The header name must be a valid HTTP token and must not be `authorization`, `cookie`, or `host`; otherwise startup fails with one sentence.
- The header value is never logged, and the header is not passed on to runs or exposed in run metadata.
- Applies to every authenticated route, including MCP and health/usage routes that need auth today.
- Docs: the serve reference and its --help list the flag and env, and say why it exists (proxies that strip Authorization).

### Acceptance criteria

- Tests: token in the custom header accepted; wrong token in it refused with 401; Authorization still works when the header is set; header ignored when unset; startup errors for OIDC mode, missing token, and a forbidden or invalid name; the value never appears in logs.
