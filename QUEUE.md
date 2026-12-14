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

## Parse usage reset times that carry a date ("resets Dec 14 at 9:50pm")

Superseded, not to be implemented: Jaiph does not detect usage limits or parse reset times (see "Remove jaiph usage and GET /usage from Jaiph"). Reset times are read by the stdlib usage.jh (task "Add usage.jh to the jaiphlang stdlib").

## Report per-model weekly quota in jaiph usage

Superseded, not to be implemented: reading plan usage moves out of Jaiph into Jaiph Factory (`flows/lib/usage.jh`), and the task "Remove jaiph usage and GET /usage from Jaiph" removes the command. Per-model weekly figures are read in the factory's usage.jh.
