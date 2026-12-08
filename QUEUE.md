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

## Run tree: steps inside a fold round or comprehension element keep their names #dev-ready

Review of 5117c0d1 (fold), 2026-12-08. Implement the whole task in one session, without asking. The package version is already 0.17.0, so write the CHANGELOG entry under `# Unreleased`.

**1. Step names are lost.** Inside a fold body, every step is renamed to the round index. With this body:

```jaiph
const s = r.chunks fold (acc: string = "", c) {
  const u = up(c)
  return "${acc}${u}"
}
```

the `up` script runs as `script [0]`, `script [1]`, … (`run_summary.jsonl`: `"func":"[0]","kind":"script","name":"[0]"`), and a def call in the body shows as `def [0]`. There is no per-round node. A body with several steps shows several `[0]` lines, and the real names are gone from the progress tree, `run_summary.jsonl`, and anything built on them (serve run trees, OTEL/Sentry step names). Check whether comprehension elements (`[review(f) for f in xs]`, sync and `async`) have the same problem, and fix both the same way.

Wanted:
- Each fold round is its own node in the run tree, labelled `[i]`, and the steps inside it are its children with their normal names (`script up`, `def add`, `prompt …`).
- A comprehension element whose expression is a single call keeps the call's name and carries the index: show it as `review [0]`, or as `[0]` with the named call as its only child, whichever fits the existing tree code better. Say which in the docs.
- `run_summary.jsonl` STEP_START / STEP_END carry the real `func` / `name` plus the index (for example an `index` field, or the `[i]` parent), so tools can group by round.
- Failure output names the failing step: `✗ script boom` under `[1]`, not `✗ script [1]`.

**2. `catch` / `recover` on a fold** currently gives the generic `E_PARSE not a statement; put the command in a script`. Report the intended message: `catch / recover cannot attach to a fold; bind its inputs first or catch inside the body`.

Acceptance:
- Runtime tests: fold with two steps per round (both names present under each `[i]`); a nested fold; sync and async comprehensions with a call element (names kept); a failing step inside a round (the failure names the step).
- The `run_summary.jsonl` shape is pinned in a test.
- An e2e progress-tree snapshot for one fold and one comprehension.
- A parser test for item 2.
- Docs: the run-tree / progress section in `docs/language.md` (fold and comprehensions). CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
