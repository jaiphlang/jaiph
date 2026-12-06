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

## Typed records follow-up: concurrent record literal fields with async

Not dev-ready: wait until the optional-values series lands. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

Record literal fields run one at a time. Allow `async` in a field (`{ a: async f(), b: async g() }`) so fan-out runs concurrently, and build the literal once every field is joined. Proposed semantics, to confirm: all async fields start in source order and the literal waits for all of them, with no cancellation; if any fails, the literal step fails with the first failing field's error in source order; `catch` on the literal step stays disallowed; each field is its own child in the run tree.

## Typed records follow-up: array indexing and length

Not dev-ready: decide whether this is wanted at all. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

`r.list[0]` and a length read are not supported; `for` is the only way to reach elements. Decide whether to add `r.list[0]` (an out-of-range failure, or a `T?` result used with `??`) and a length form, or keep `for` as the only access path. If added, `r.list[0] ?? default` follows the optional-values model naturally.
