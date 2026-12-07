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

## fold: `xs fold (acc, x) { return … } ?? default`

Not dev-ready: build it only when a real program needs it (a rolling summary, a draft refined document by document, a plan updated after each step). Until then, a script handles aggregation. Design agreed 2026-12-07: postfix `fold`, shaped like `recover`; no assignment; the accumulator starts absent.

Every binding in Jaiph is immutable, and this keeps it that way. The one gap is a loop where each round needs the previous round's result. A comprehension can't express it, because its elements are independent. A script can carry state but can't call prompts. Close the gap with a postfix `fold` on an array, shaped like `call() recover (err) { … }`:

```jaiph
const summary = r.chunks fold (acc, chunk) {
  return prompt "Summary so far: ${acc ?? "(none)"}. Extend it with: ${chunk}"
} ?? ""
```

Semantics:
1. **Form:** `SOURCE fold (ACC, X) { body }`, valid wherever a value-producing call is (`const`, `return`). `SOURCE` is an array-typed name, field path, or index. An optional array needs `?? []`. The accumulator comes first, as in JS `reduce`, Python `reduce`, and Kotlin `fold`.
2. **The accumulator starts absent.** In the first round, `ACC` is absent. In each later round, it is the previous round's return value. `ACC` has type `R?`, where `R` is the type the body returns, so the body reads it with `??` (`acc ?? 0`, `acc ?? ""`). There is no initial-value syntax.
3. **The result is `R?`.** It is the last returned value, or absent for an empty source, so a definite use needs `??`: `const s = xs fold (acc, x) { … } ?? ""`. Write `?? ` directly after the closing `}`.
4. **Typing:** `R` is inferred from the body's `return` expressions. When a `return` depends on `ACC`, so that `R` cannot be inferred, the accumulator must be annotated: `fold (acc: Summary?, x)` (E_VALIDATE otherwise, with a hint to add the annotation). Every `return` must be assignable to `R`.
5. **`return` in a fold body returns the next accumulator**, not from the enclosing def. Every path through the body must `return` (E_VALIDATE otherwise); to keep the value, write `return acc` (with an annotation, or `return acc ?? <default>`). Document this explicitly in `docs/language.md` next to `catch` / `recover`.
6. **No assignment:** `ACC` and `X` are fresh immutable bindings in each round, and are not visible after the fold.
7. **Strictly sequential.** `async` anywhere in the body is E_VALIDATE. Each round is a child step in the run tree, labelled `[i]`.
8. **Failure:** a failing step fails the fold. `catch` / `recover` on steps inside the body work as usual. `catch` / `recover` on the fold itself is disallowed (bind the inputs first), like record literals.
9. **Nested:** an inner fold's `return` belongs to the inner body. An inner body can read the outer `acc` and `x`.
10. **No `map` / `filter` in this form.** Comprehensions cover them. `fold` has a postfix form only because a comprehension can't express it.

Open question: an early exit that keeps the current value (`break acc`). Leave it out unless a real program needs it.
