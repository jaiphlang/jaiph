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

## Review and fix the follow-up fixes (nested-def scope, mock returns, type-checker fixes, type error messages) #dev-ready

Review the four tasks above as landed, and the earlier fix commit 60ded402 (nested-def static types, dotted-field `match` arms, escaped-quote `if` operands, def-header stray-token error).

### What to do

- Read each commit's diff. For every change, write adversarial `.jh` programs and run them with `jaiph run --raw` and `jaiph test`: nested defs inside comprehensions, `for`, `fold`, `catch`/`recover`, async branches, recursion, nested-in-nested; mocks of imported defs; record/array returns with number/boolean fields.
- Check that the validator and the runtime agree on every name's type and value inside a nested def.
- Check `jaiph format` round-trips every new form, and that docs examples still compile.
- Fix every confirmed finding in this task, each with a test that fails without it. A finding left unfixed goes in the completion notes with a reason.

### Acceptance

- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.
