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

## Numeric comparisons `<` `<=` `>` `>=` in conditions #dev-ready

Design agreed 2026-12-07: comparisons yes, general arithmetic no (computation stays in scripts). Implement the whole task in one session, without asking.

Agents return scores and counts, and the program needs to branch on them. Today `if` has only `==`, `!=`, `=~`, and `!~` against a string or regex operand, so comparing two numbers needs a script round trip. Add ordering comparisons on numbers:

```jaiph
const r = prompt review(diff) returns "{ score: number, issues: [{ severity: number, note: string }] }"
if r.score < 7 { … }
if r.issues.length > 0 { … }
const risky = [i.note for i in r.issues if i.severity >= 3]
```

Semantics:
1. **Operators:** `<`, `<=`, `>`, and `>=` join `if_op` in `if`, `else if`, and comprehension filters (the shared condition parser in `src/parse/if-condition.ts`).
2. **Operands:** the left side is the existing subject form (a name, field path, index, `.length`, or a `??` coalesce). The right side is a number literal (integer or decimal, optionally negative: `7`, `0.5`, `-1`) or a `number`-typed name or field path. Both sides must have the static type `number` (E_VALIDATE otherwise, for example `"r.title" is a string; < compares numbers`). An optional side needs `??` (`if r.score ?? 0 < 7`), as everywhere.
3. **Equality on numbers:** `==` and `!=` with a number literal on the right (`if r.count == 0`) compare numerically, so `1.0 == 1` is true. Today the right side of `==` must be a string. A string literal compared against a number subject stays an E_VALIDATE type error. String `==` is unchanged.
4. **Runtime:** compare as JSON numbers (IEEE doubles), exactly as stored in the canonical value. No coercion from strings: a number reaches a comparison only through a typed value.
5. **`match` arms:** add numeric patterns only if it falls out cheaply (`match r.score { 0 => …, _ => … }` for equality). Ordering patterns in `match` are out of scope.
6. **No arithmetic:** `+ - * /` stay unsupported. The E_PARSE for an operator in a condition should say: `arithmetic is not supported; compute it in a script`.

Acceptance:
- Parser tests: every operator, negative and decimal literals, a name on the right, `??` on the left, and a comprehension filter.
- Validator tests: a string subject with `<`; a string literal against a number subject; an optional subject without `??`; `==` with a number literal.
- Runtime tests: each operator at the boundary (`7 < 7` is false, `7 <= 7` is true); a decimal; a negative number; `.length > 0` on an empty and a non-empty array; a field-path-to-field-path comparison; a filter `[x for x in xs if x.n >= 2]`.
- Formatter round-trip.
- Docs: `docs/language.md` `if` and the comprehension filter; the `docs/grammar.md` `if_op` / `if_operand` EBNF and the validation catalog; the `docs/jaiph-skill.md` mistake list ("compare numbers with < > directly; compute in a script"; run `npm run build` afterwards). CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
