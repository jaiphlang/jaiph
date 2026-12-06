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

## Breaking: string parameters take raw text on the command line; scalar parameters keep their declared type #dev-ready

Review findings on 65d95933 (optional parameters) and 4b92472c (MCP schemas), checked on a fresh build of HEAD. Implement all of it in one session, without asking.

**1. Raw text for string parameters on `jaiph run`.** Today a typed parameter takes one JSON value as text, so `def main(a: string)` rejects `jaiph run f.jh hello` with `argument "a": not valid JSON: Unexpected token 'h'…` and only accepts `'"hello"'`. An untyped `main(a)` takes `hello` as is. Adding a type to a parameter should not change how you quote it on a shell command line. The new rule for positional `jaiph run` arguments:
- `string`, `string?`, and string-literal enums (`"a" | "b"`): the argument is the raw text, never JSON-decoded. `jaiph run f.jh hello` binds `hello`, and `jaiph run f.jh '"hi"'` binds `"hi"` with its quotes. An enum checks the raw text against its members.
- `number`, `boolean`, records, and arrays: the argument is one JSON value, as today.
- `jaiph mcp` `tools/call` and `jaiph serve` REST are unchanged. They already carry JSON values (a string field is a JSON string).

**2. An explicit `""` is a present empty string for `string?`, not absent.** `def main(note: string?)` with `const n = note ?? "ABSENT"`: `jaiph run f.jh ""` currently logs `ABSENT`, but `docs/cli.md` already states the rule correctly. An omitted trailing argument is the only way to be absent on the command line. MCP already gets this right (`{"note": ""}` gives `""`, and `{}` gives absent), so keep it. Remove the `args[i] === "" && optional.has(name)` shortcut in `bindEntryArgs` (`src/runtime/kernel/schema.ts`). Carry "omitted" as fewer positional args, or as an explicit absent marker from the MCP/serve layer, never as `""`. For `number?`, records, and arrays, `""` stays a parse error.

**3. Bug: a scalar-typed parameter is statically typed `string`.** With `type Out = { count: number }` and `def f(n: number)`, each of these fails with `expected number, got string`:
- `const m: number = n`
- `const r: Out = { count: n }`
- `def f(n: number): Out { return { count: n } }`

Record-typed parameters are fine. Give every typed parameter its declared static type in the validator (`number`, `boolean`, enums, arrays, and `T?`, which then needs `??`).

**4. Message cleanup.**
- A malformed JSON argument currently leaks the engine's parser text (`not valid JSON: Unexpected token 'x', "x" is not valid JSON`). Say what was expected, for example `argument "n": expected number, got "x"`.
- Check that MCP's missing-required-argument error no longer says "missing or non-string argument(s)" (typed arguments are JSON values now), and use the `missing argument "<name>"` wording.

**Out of scope:** `.jaiph/**`. The maintainer migrates `gh_ci_passes.jh`, `prepare_release.jh`, and `security_review.jh` (entry parameters that callers omit) after this lands. `jaiph compile .jaiph` must still pass.

**Acceptance:**
- Runtime/CLI tests: `jaiph run` with `a: string` given `hello`, `'"hi"'`, and `""`; `note: string?` given nothing, `""`, and `x`; a string enum with a member and a non-member; `n: number` given `5`, `x`, and `'"5"'`; a record parameter given JSON.
- MCP and serve tests: `""`, an omitted optional, and a missing required parameter.
- Validator tests for item 3: one per scalar kind, plus an optional scalar needing `??`.
- Docs: `docs/cli.md` entry-argument rule, `docs/language.md` typed parameters, and the `docs/jaiph-skill.md` mistakes list (run `npm run build` afterwards). CHANGELOG under Unreleased, marked **Breaking** (string parameters no longer accept JSON-quoted text).
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: concurrent record literal fields with async

Not dev-ready: wait until the optional-values series lands. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

Record literal fields run one at a time. Allow `async` in a field (`{ a: async f(), b: async g() }`) so fan-out runs concurrently, and build the literal once every field is joined. Proposed semantics, to confirm: all async fields start in source order and the literal waits for all of them, with no cancellation; if any fails, the literal step fails with the first failing field's error in source order; `catch` on the literal step stays disallowed; each field is its own child in the run tree.

## Typed records follow-up: array indexing and length

Not dev-ready: decide whether this is wanted at all. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

`r.list[0]` and a length read are not supported; `for` is the only way to reach elements. Decide whether to add `r.list[0]` (an out-of-range failure, or a `T?` result used with `??`) and a length form, or keep `for` as the only access path. If added, `r.list[0] ?? default` follows the optional-values model naturally.
