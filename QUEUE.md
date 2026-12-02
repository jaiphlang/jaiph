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
