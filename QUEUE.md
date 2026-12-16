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

## Review and fix the TypeExpr parsing rework #dev-ready

Review the change that moved every type annotation onto one `TypeExpr` AST parsed from the main token stream, with one unquoted `returns` spelling and optionality on the type (queue task "Parse every type annotation into one TypeExpr AST from the main token stream"), then fix what the review finds. If that task has not landed, say so in the PO notes and complete this one with no code change.

### Finding the change

Use `git log --oneline` on the current branch. Pick the commits whose messages or CHANGELOG Unreleased entries cover type parsing, `TypeExpr`, `returns` syntax, or the removal of the schema-string path, and review their combined diff.

### What to check

- **No text path left:**
  - no layer (validator, type world, runtime, formatter, MCP / serve schema generation, the test runner, editor tooling) still re-parses type text or carries a type as a string;
  - no stale `returnsRef` / `paramOptional` / `returnTypeOptional` / `accTypeOptional` reads;
  - comments describing the old "flat returns schema" are gone.
- **Grammar edge cases:**
  - deeply nested records and arrays;
  - an enum containing `,` `}` `]` `?` or escaped quotes;
  - a multi-line record type in a `returns`;
  - comments inside a multi-line type;
  - a trailing separator;
  - a reserved field name;
  - `T?` in every allowed and forbidden position;
  - a type name that is lowercase or shadows a scalar.
- **Error positions:** exact line and column for errors inside types, including multi-line ones.
- **Migration:**
  - the quoted `returns "…"` error and hint are right;
  - every `.jh` file in the repo, docs sample, example and fixture uses the new form;
  - the docs sample compile test covers the changed docs. That test only parses code fences that start at column 0 in docs/*.md, so check indented examples by hand.
- **Behavior parity:** runtime checks of script output, prompt answers, entry arguments and mocks give the same results and messages as before. The MCP / serve JSON schemas are unchanged for the same types.
- **Formatter:** idempotent on every type position, and multi-line records keep their layout rules.
- **Editor grammars:** tree-sitter and VS Code / Zed highlighting accept unquoted `returns { … }` without ERROR nodes.
- **Docs and CHANGELOG:** the Breaking entry and migration are accurate, and the released notes are unchanged.

### Required behavior

Fix every confirmed finding in this task. A finding left unfixed goes in the PO notes with the reason.

### Acceptance

- The PO notes list each finding, whether it was fixed, and the covering test.
- Every fix has a test that fails without it.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.
