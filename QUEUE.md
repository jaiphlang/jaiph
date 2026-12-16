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

## No shadowing: a name bound once is never bound again where it is visible #dev-ready

Breaking change, allowed. Within one file a name means one thing wherever it is visible. Reusing a visible name is a name collision, `E_VALIDATE`, with no exceptions. Another file may use the same name; it is reached as `alias.name` through an import, so it never collides.

### Current behavior

Same-scope rebinds and a `for` iterator that reuses a name are already rejected (`cannot rebind immutable name "x"; already bound as … at file.jh:N`, `for loop iterator "x" conflicts with an existing binding`). Everything else shadows silently:

- A `const` (or capture) inside an `if` / `match` arm / loop / `catch` body that reuses a def param or enclosing `const`: the inner binding wins until the block ends.
- A comprehension variable that reuses a visible name: `const x = "outer"` then `[x for x in xs]`.
- A def-local `const`, param, capture, or nested decl that reuses a module-level name (`const who` at top level, `const who` inside a def; a nested `def` named like a module def / script / prompt).
- A nested `def` / `prompt` parameter that reuses an enclosing name.

The validator also gets the types wrong when shadowing happens: a branch-local string `const n` that shadows `const n: number` keeps the number type (`flatTypes` / `flatNumberVars` in `src/transpile/validate-def-scope.ts` never record a string shadow), so this passes validation and logs `{"q":"str"}`:

```
export def main() {
  const n: number = 7
  if n == 7 {
    const n = "str"
    const q: number = n
    const r = { q: q }
    log "${r}"
  }
}
```

### Required behavior

- Every binding form is checked against every name visible at its declaration point. Binding forms: def / prompt params (module-level and nested), `const`, captures, `for` / comprehension / `fold` variables, `catch` / `recover` bindings, nested `def` / `script` / `prompt` names. Visible names: the module's own top-level names (`const`, `def`, `script`, `prompt`, `channel`, import aliases, `type` names) and every enclosing binding up the scope chain.
- A collision is `E_VALIDATE` at the new binding's name: `name "x" is already bound as <kind> at file.jh:N; pick another name`. Reuse the existing `cannot rebind immutable name` message if it reads well; one message for every form.
- Bindings in sibling scopes that never see each other do not collide: two defs may each have `const out`; an `if` arm and its `else` arm may each declare `const msg`; a `const` after a block may reuse a name that was declared only inside that block.
- Self-recursion of a nested `def` still works (its own name is not a collision with itself).
- With shadowing gone, the example above is `E_VALIDATE` at the inner `const n`. Then remove code that existed only to support shadowing and is now dead (shadow-aware lookups, call-site-shadow handling for nested defs, docs sentences about shadowing). Keep the nested-def rule that an enclosing `const` declared after the nested `def` is not visible to it. Let `eslint` `max-lines` caps go down where code is removed; do not raise any cap.
- Fix every `.jh` / `.test.jh` file in the repo that breaks (examples, docs samples, e2e, fixtures, `.jaiph/` libraries) by renaming.

### Acceptance

- Validator tests, one per binding form, each failing without the change: branch `const` vs a param, a `match` arm capture vs an enclosing `const`, a comprehension variable, a `fold` variable, a `catch` binding, a def-local `const` vs a module `const`, a nested `def` named like a module def, a nested def param vs an enclosing `const`, and the typed example above. Plus tests that sibling-scope reuse and nested-def self-recursion still pass.
- docs/language.md: the "Shadowing" row in Nested declarations, the nested `def` / `prompt` rows ("A parameter of the nested def shadows…"), the module-level `const` "A parameter of the same name shadows it" sentence, and the immutability paragraph state the one rule. docs/grammar.md error table lists the collision.
- CHANGELOG Unreleased: a Breaking bullet with the migration (rename the inner binding) and an entry.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
