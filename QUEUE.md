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

## Make parse errors for common agent mistakes say what to change #dev-ready

Source: code audit 2026-11-15. Messages captured verbatim from the built CLI.

### Current behavior

| Input (inside a def) | Message today | Problem |
|---|---|---|
| `h` where `h` is a def (missing parentheses) | `E_PARSE not a statement; put the command in a script` (`src/parse/stmt-decl.ts` near line 198) | Sends the author to write a script instead of adding `()` |
| `while a == "x" {` | same message | No hint about `for` / `recover` |
| `log 'hello'` | `anonymous inline script requires argument list after closing quote: 'body'(args) or 'body'()` (`src/parse/inline-script.ts` near line 109) | A wrong-quote mistake reported as a script problem |
| `h() \|\| fail "x"` | `unexpected content after call call: '…'; shell redirection (>, \|, &) is not supported — use a script block` (`src/parse/core.ts` near line 91) | "call call" stutter, column 1, should point to `catch` |
| `const r = prompt Summarize this` | `after prompt body expected keyword "returns" with quoted schema … or end of line` | The real problem is the unquoted prompt body |
| `const r = prompt "x" returns { verdict: string }` | same message | `returns` is present; the schema lacks quotes |
| `if a == b {` / `if a {` | `invalid if syntax; expected: if <identifier> <op> <operand> { ... }` | Does not say which part is wrong |
| `export def main(a = "x")` | `invalid parameter name "a = "x""; must be an identifier` | Should say defaults and types are not supported |

### Required behavior

Messages (code stays `E_PARSE`, column points at the offending token, never column 1 unless that is where it is):

- bare identifier that is the name of a def or script visible to the parser in the same module → `"h" is a def; call it with parentheses: h()`. For any other bare word keep the existing message.
- `while …` → `"while" is not supported; use "for <name> in <list>" or "recover" to loop`. Same style for `try` (→ `catch`).
- single-quoted text after `log` / `logerr` / `logwarn` / `fail` / `return` with no `(` after the closing quote → `strings use double quotes: "hello"`.
- `call() || …` and `call() && …` → `"||" is not supported; handle failure with: call() catch (err) { … }`. Fix the "call call" stutter everywhere.
- unquoted prompt body → `prompt text must be a quoted string or """ block`.
- `returns` followed by a non-string → `returns schema must be a quoted string: returns "{ verdict: string }"`.
- `if` with a missing operator → `if needs a comparison: if <name> == "value" { … }`; `if` with a non-literal right operand → say the right side must be a string, regex or number literal (match what the parser really accepts).
- parameter with `=` or `:` → `parameters are bare names; default values and types are not supported`.

### Acceptance

- Every input in the table (plus `try {` and `h() && g()`) is in `test-fixtures/compiler-txtar/parse-errors.txt` with the new message and correct column; snapshot refreshed.
- No message in the snapshot contains `call call`.
- `docs/jaiph-skill.md` "common mistakes" section lists the same fixes; run `npm run build` so `src/runtime/embedded-assets.ts` matches it.
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## jaiph serve: DELETE /runs/{id} removes a finished run and its files #dev-ready

Source: jaiph-factory sandboxing design, 2026-12-02. The factory copies each finished run (journal and artifacts) out of a long-lived `jaiph serve` worker through the API. The worker's runs then pile up on its disk, which in a container is memory-backed (`tmpfs`) and limited. Eviction (`JAIPH_SERVE_RETAIN_RUNS`, `JAIPH_SERVE_RETAIN_AGE_SEC` in `src/cli/serve/run-registry.ts`) drops runs from memory only; their directories stay on disk.

### Current behavior

- There is no way for a caller to tell the worker it is done with a run. A run's directory under `JAIPH_RUNS_DIR` stays until the worker's disk is wiped.

### Required behavior

- `DELETE /runs/{id}` on a terminal run (succeeded, failed, cancelled, interrupted) removes its registry record, its idempotency-index entry, and its run directory with everything in it, including artifacts and nested runs' directories under it. Answers `204`.
- On a run that is not terminal: `409 E_RUN_ACTIVE`, nothing removed. Unknown id: `404`.
- Needs the `cancel` capability, and under OIDC the principal must own the run, as for `POST /runs/{id}/cancel`.
- A later `GET /runs/{id}` is `404`. A `POST /{name}` that reuses the deleted run's idempotency key starts a new run.
- Removing the directory never follows a symlink out of the runs dir.
- The route appears in `GET /openapi.json`, the serve docs and the README's endpoint list.

### Acceptance

- Tests: delete a finished run, then `GET /runs/{id}` is `404` and its directory is gone; delete a running run is `409` and nothing changes; a symlink inside the run dir pointing outside is removed as a link, and its target is untouched; ownership is enforced under OIDC; the idempotency key is free after delete.
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.
