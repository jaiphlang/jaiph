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

## Typed records follow-up: MCP and serve schemas from typed parameters and returns #dev-ready #in-progress

Depends on the optional-parameters task. Typed entry-def parameters are parsed at the entry, but `jaiph mcp` advertises every parameter as a string in `tools/list` `inputSchema` (and `src/cli/shared/mcp-tools.ts` lists them all as `required`). `serve`'s OpenAPI document does not describe them either. The decisions below are made; implement them.

### Rules

1. **JSON Schema from types,** in one shared helper next to the type world (for example `src/type-json-schema.ts`), used by MCP and serve:
   - `string`, `number`, and `boolean` map to `{ "type": … }`.
   - An enum maps to `{ "type": "string", "enum": [ … ] }`.
   - `[T]` maps to `{ "type": "array", "items": … }`.
   - A record maps to `{ "type": "object", "properties": { … }, "required": [the non-optional fields, in declared order], "additionalProperties": false }`.
   - Named types are expanded inline, without `$ref`.
   - An untyped parameter is `{ "type": "string" }`.
2. **`inputSchema`:** each parameter's property comes from rule 1, and the top-level `required` lists only the required parameters, so `name: T?` parameters are left out. Existing `# <param>: text` descriptions stay.
3. **`tools/call` arguments:** a typed parameter accepts a JSON value of the declared shape (object, array, number, or boolean). For compatibility it also accepts a string holding that JSON. Both go through the existing strict entry check (`checkEntryArg`), so canonicalisation and errors are identical. A type error is a tool error result (`isError: true`) with the `argument "<name>": …` message, not a protocol error.
4. **Structured output:** a def declared with a definite record return type (`: T`, where `T` is a record) gets `outputSchema` (rule 1) in `tools/list`. Its successful result carries `structuredContent` (the canonical record) and a text content block with the same canonical JSON. Other return types, including `: T?`, arrays, and scalars, keep today's text-only result, because MCP requires `outputSchema` to be an object.
5. **serve:**
   - The OpenAPI request-body schema per def comes from rules 1–2.
   - Request bodies are checked with the rule 3 path, and fail with HTTP 400 and the message.
   - For a record-returning def, the run response also carries the canonical record as a JSON value. Pick a field name consistent with the existing response shape, and document it in the OpenAPI response schema.
   - HTTP MCP behaves exactly like stdio MCP.

### Acceptance

- Unit tests for the rule 1 schema helper, covering nested records, arrays of records, enums, optional fields, and named and imported types.
- MCP tests (stdio, plus HTTP via serve):
  - `tools/list` schemas: typed, untyped, and optional parameters, and `outputSchema` present only for record returns
  - `tools/call` with an object argument and with a JSON-string argument, both producing the same canonical result
  - a type error giving `isError` with the message
  - `structuredContent` on a record-returning def
- Serve tests: the OpenAPI document matches, a bad body gives 400, and a record-returning def's response includes the JSON value.
- e2e: extend an existing MCP or serve e2e script with one typed tool (object argument in, structured output back).
- Docs: `docs/mcp.md` and `docs/serve.md` cover typed parameters, optional parameters, and structured output. Move the follow-up in the design doc to an Implemented note. CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: optional parameters `name: T?` and strict entry arguments #dev-ready

Re-queued 2026-12-06. The first attempt (run 13-07-26) correctly stopped because `??` did not exist yet, but the flow archived it anyway (commit 7737c0f7). `??` and `T?` values landed in 5c674404, so this task is unblocked. Implement the whole task in one session, without asking.


Depends on the optional-values task (`T?`, `??`). Parameters become optional slots. Today an entry argument left off `jaiph run` is silently unbound (`bindEntryArgs` in `src/runtime/kernel/schema.ts` skips it).

```jaiph
def greet(name: string?) {
  log "hello ${name ?? "world"}"
}

export def main(target, who: string?) {   # `jaiph run x.jh repo` leaves who absent
  const r = load()
  greet(r.user.name)                 # optional → optional parameter: passed as is
  greet()                            # trailing optional argument omitted: absent
  greet(who)
}
```

### Rules

1. **Declaring a parameter optional:** a def or named-prompt parameter is optional when its type ends in `?`, as in `name: string?`, `r: Review?`, or `tags: [string]?`. There is no untyped optional form. The bare `name?` is `E_PARSE optional is written on the type: name: string?`, and so is `name?: T`.
2. **Optional parameters come after required ones:** `E_PARSE optional parameters must come after required ones`.
3. **Inside the body,** an optional parameter is a `T?` source. Every rule from the optional-values task applies, so it needs `??` except in optional slots.
4. **At call sites:**
   - An optional parameter is an optional slot: it accepts a `T?` or a `T` argument.
   - A required or untyped parameter needs `??` on an optional argument (already enforced).
   - Trailing optional arguments may be left out, and they are then absent.
   - Fewer arguments than the required parameters is `E_VALIDATE`; keep the existing arity message if one exists.
   - Scripts have no typed parameters, so a script argument always needs a definite value.
5. **Entry defs** (`jaiph run`, `jaiph mcp` `tools/call`, `jaiph serve` REST):
   - A missing required argument fails before any step runs with `missing argument "<name>"`, on the same path and with the same exit behavior as typed-argument errors.
   - A missing optional argument is absent. An explicit `""` is a present empty string for `string?`, and is a parse error for a record or array type (strict JSON rule).
6. **No declaration-site defaults:** `name: string? = "x"` and `name = "x"` stay `E_PARSE`, with the message pointing at `??` at the use site.
7. **Runtime:** absence passes through def-call arguments with the same representation as in the optional-values task, never as `""`.
8. **Formatter:** emits `name: T?` and round-trips.

### Migration in the same commit

Check `examples/*.jh` (for example, `examples/say_hello.test.jh` calls `hello.main()` with no argument on purpose: make that parameter `name_arg: string?` and keep the test's intended failure) and every e2e program for runs launched with fewer arguments than declared, and mark those parameters optional (with `??` at their uses). Do not edit `.jaiph/**` (your safety constraints forbid it): the maintainer migrates the `.jaiph/*.jh` entry defs after this lands. List in your reply each `.jaiph/*.jh` entry parameter that callers may omit. `jaiph compile .jaiph` must still pass.

### Acceptance

- Parser and validator tests with line and column for rules 1, 2, 4, and 6. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests: an optional parameter absent, present, and omitted at the call; absence passed through two def calls; a record-typed optional parameter.
- Entry tests on `jaiph run`, MCP `tools/call`, and serve REST: a missing required argument fails with the message, a missing optional one is absent, and an explicit `""` behaves per rule 5.
- Docs: `docs/language.md` typed parameters; `docs/grammar.md` EBNF and validation catalog; the `docs/cli.md` entry-argument rule; `docs/jaiph-skill.md`, where the "parameter default value" mistake bullet now reads "use `name: T?` and `??`" (run `npm run build` afterwards); and a dated note in the design doc. CHANGELOG under Unreleased, marked **Breaking**.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records: end-to-end tour program, docs consistency pass, CHANGELOG summary #dev-ready

Runs last in the typed-records series. Earlier tasks changed the language several times: the `T?` suffix, `??`, optional parameters, `for` over arrays only, JSON hardening, and MCP schemas. Each task updated docs locally. This task makes the whole consistent and proves the features work together.

### Required

1. **A tour program:** `e2e/typed_records_tour.jh` plus an e2e test script that runs it and asserts the exact output. The program must use, in one flow:
   - a named `type` used by a typed `script … returns T`
   - a mocked or scripted prompt `returns T`
   - a record literal with a call field
   - `for` over an array field and over `r.tags ?? []`
   - an optional chain with `??`
   - a def with an optional parameter, called with and without it
   - a `: T?` def
   - a typed channel `send`
   - canonical JSON output of a record with absent fields

   Use scripts, not live agents, so it is deterministic in CI. Also add `e2e/typed_records_tour.test.jh` with mocked prompts.
2. **A docs consistency pass:** `docs/language.md`, `docs/grammar.md`, `docs/spec-typed-records.md`, `docs/jaiph-skill.md`, `docs/mcp.md`, `docs/serve.md`, `docs/why-jaiph.md`, and `design/2026-12-05-typed-records.md`.
   - Every code sample compiles. Extract each `jaiph` fenced block and run `jaiph compile` on it, skipping blocks marked as intentionally invalid.
   - No old syntax remains: `name?:`, `as`, `for` over a string, bare optional reads, or an unescaped literal `${`.
   - The grammar EBNF matches the parser.
   - The validation catalog lists every new error message, word for word.
   - The design doc's Follow-ups list is reduced to what is truly open: async record literal fields, and array indexing and length.
   - Keep the skill under its 120 body-line cap, then run `npm run build`.
3. **CHANGELOG:** in Unreleased, merge the typed-records entries into one coherent group. Write the Summary as 3–5 short bullets on what users gain, in the style of the 0.16.3 entry, and mark the breaking changes clearly with a short migration list (`name?: T` → `name: T?`, `for` over lines → `returns { items: [string] }`, bare optional reads → `??`, a literal `${` → `\${`).

### Acceptance

- The new e2e script passes on macOS and Linux CI. `jaiph test e2e/typed_records_tour.test.jh` passes.
- `npm test` (including the docs tests), `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: concurrent record literal fields with async

Not dev-ready: wait until the optional-values series lands. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

Record literal fields run one at a time. Allow `async` in a field (`{ a: async f(), b: async g() }`) so fan-out runs concurrently, and build the literal once every field is joined. Proposed semantics, to confirm: all async fields start in source order and the literal waits for all of them, with no cancellation; if any fails, the literal step fails with the first failing field's error in source order; `catch` on the literal step stays disallowed; each field is its own child in the run tree.

## Typed records follow-up: array indexing and length

Not dev-ready: decide whether this is wanted at all. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

`r.list[0]` and a length read are not supported; `for` is the only way to reach elements. Decide whether to add `r.list[0]` (an out-of-range failure, or a `T?` result used with `??`) and a length form, or keep `for` as the only access path. If added, `r.list[0] ?? default` follows the optional-values model naturally.
