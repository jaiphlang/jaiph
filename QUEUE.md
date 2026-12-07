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

## Typed records follow-up: array indexing and length #dev-ready

Design confirmed 2026-12-07: add indexing with an optional result, and a length form. Design doc: `design/2026-12-05-typed-records.md`, "Follow-ups". Implement the whole task in one session, without asking.

Today `for` is the only way to reach array elements. Add:

1. **Indexing `xs[i]`** on any array-typed value (a const, a field path such as `r.list`, or a parameter). The result has the static type `T?` for an element type `T`, so a definite use needs `??`, exactly like an optional field: `r.list[0] ?? "none"`, `r.items[0].name ?? ""` (chaining maps over absence, with no `.?`).
   - The index is a non-negative integer literal or a `number`-typed name.
   - An out-of-range, negative, or non-integer index gives absent at runtime, never a failure.
   - Indexing a non-array type is E_VALIDATE, and so is a non-number index.
   - Indexes chain: `m[0][1] ?? ""` on `[[string]]`, `r.rows[0].cells[2]`.
2. **Length `xs.length`** on an array-typed value, with the static type `number` (definite, no `??`). `.length` is only valid on arrays: on a record it is ordinary field access (a field named `length` keeps working), and on a string it is E_VALIDATE. On an optional array (`r.tags` of type `[string]?`), `r.tags.length` maps to `number?`, so you write `r.tags.length ?? 0`.
3. Both work everywhere a field path works today: interpolation (`"${r.list.length}"`, `"${r.list[0] ?? "-"}"`), `if`/`match` subjects, call arguments, record literal fields, `return`, and `send`.

Acceptance:
- Runtime tests: in range, out of range, negative, non-integer number index, a `number` const index, nested indexing, indexing through an optional field, `.length` on an empty array, `.length` on an optional array with `??`, and a record with a field named `length`.
- Validator tests: a bare `xs[0]` without `??` is an error, and so is indexing a string, a string index, and `.length` on a string.
- Formatter round-trip.
- Docs: `docs/language.md` field paths and the optional-values section; `docs/grammar.md` EBNF and the validation catalog; the `docs/jaiph-skill.md` mistake list where it says `for` is the only access path (run `npm run build` afterwards); an Implemented note in the design doc. CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
