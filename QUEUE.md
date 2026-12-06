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

## Typed records follow-up: MCP and serve schemas from typed parameters and returns #dev-ready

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
