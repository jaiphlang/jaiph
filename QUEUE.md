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

## Typed records 11/11: document typed records for users and agents #dev-ready

Publish user-facing documentation for typed records once the feature tasks have landed. The design is `design/2026-12-05-typed-records.md`; the reference pages (`docs/language.md`, `docs/grammar.md`) were updated by each feature task. Only document behaviour that is in the tree: check each feature (`type`, `prompt … returns T`, `script … returns T`, deep field access, record literals (including call and prompt fields), `const r: T`, `def …: T`, typed params, mock validation, typed channels, `for` over arrays) with a compiling sample before describing it, and leave out anything not implemented.

### Required behavior

1. New explanation page `docs/spec-typed-records.md` (front matter like `docs/spec-async-handles.md`: `title`, `permalink: /spec-typed-records`, `diataxis: explanation`, `redirect_from`). Content: the two-zone model (static inside, checked where text enters: prompts, scripts, entry arguments), why `returns` lives on declarations and there is no conversion operator, canonical JSON when values leave the program, what is deliberately missing (`as` / text-to-record conversion, mutation, `async` literal fields) and why. Summary-first and within the size rules in `integration/docs-structure.test.ts`. Link reference sections instead of restating rules (ADR `design/0003-docs-one-fact-one-owner.md`).
2. Add it to the Explanation section of the nav in `docs/_layouts/docs.html` (exactly once; `integration/docs-nav-structure-task7.test.ts`).
3. `docs/jaiph-skill.md`: a short section with one end-to-end example and the rules an agent writing Jaiph needs (`type`, `prompt/script … returns T`, record literals, `const r: T`, `def …: T`, typed params). Run `npm run build` so `src/runtime/kernel/embedded-assets.ts` is regenerated, and commit the regenerated file.
4. `docs/why-jaiph.md` "Strict structure around AI steps" mentions named types and typed script results in one or two sentences.
5. Every code sample compiles (`integration/docs-sample-compile.test.ts`).
6. Set the design doc's **Status** to `shipped` and list anything that changed during implementation.

### Acceptance

- `integration/docs-*.test.ts`, `npm test`, and `npm run lint` pass.
- `src/runtime/kernel/embedded-assets.ts` matches `docs/jaiph-skill.md` after `npm run build` (no diff).
- CHANGELOG entry under Unreleased.
