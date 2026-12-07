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

## Join an array into a string: `xs.join(sep)` #dev-ready

Design agreed 2026-12-07. Implement the whole task in one session, without asking.

An array in `${…}` prints as canonical JSON. Building prompt text from a list (one file per line, comma-separated names) has no clean form. Add `xs.join(sep)`, next to `xs.length`:

```jaiph
log "files: ${r.files.join(", ")}"
const listing = """
  Review these files:
  ${[f.path for f in r.files].join("\n")}
"""
```

Semantics:
1. `xs.join(sep)` is valid on an array-typed field path (a name, field path, or index result) wherever `xs.length` is: in `${…}`, `const`, `if`/`match` subjects, call arguments, literal fields, `return`, and `send`. Inside `${…}` it may also wrap a comprehension (`${[… for …].join(", ")}`) once the comprehension task lands. If that one lands later, add the form there.
2. `sep` is a double-quoted string literal (the ordinary escapes, so `"\n"` is a newline; no interpolation inside the separator) or a `string`-typed name.
3. The element type must be `string`, `number`, `boolean`, or a string enum. Numbers and booleans print as their canonical JSON text. Record or array elements are E_VALIDATE: `join needs scalar elements; map them first, for example [x.name for x in xs].join(", ")`.
4. The result type is `string`. On an optional array (`[string]?`), `.join` maps to `string?`, so `r.tags.join(", ") ?? ""`. An empty array gives `""`.
5. Like `.length`, `.join` is array-only: on a record, a field named `join` stays ordinary field access (`r.join` without a call), and `.join(…)` on a string or record is E_VALIDATE.


**Also in this task: binding a name to another name.** `const r2 = r` inside a def fails with `E_PARSE invalid const value; expected a string, number, call, prompt, match, or script`, so a record (or any value) cannot be given a second name without a call. Allow `const NAME = OTHER` and `const NAME: T = OTHER`, where `OTHER` is a bare name or a field path (`const owner = r.meta.owner ?? "-"` already works through `??`). The new name gets the static type of `OTHER`, including `T?`, which then needs `??` at its uses. Add parser, validator, and runtime tests: a record, a string, an optional field, and an annotation mismatch (E_VALIDATE).

Acceptance:
- Validator and runtime tests: string, number, and enum elements; record elements rejected; `"\n"` and `", "` separators; a name separator; an empty array; an optional array with `??`; a record with a `join` field; `.join` on a string rejected; inside `${…}` and in a triple-quoted prompt body.
- Formatter round-trip.
- Docs: `docs/language.md` (next to `.length`), `docs/grammar.md`, `docs/jaiph-skill.md` (run `npm run build` afterwards), and CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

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
