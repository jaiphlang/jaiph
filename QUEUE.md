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

## Breaking: optional values `T?` flow through the program; use them with `??` #dev-ready

> **Re-queued 2026-12-06.** The first attempt (run 12-39-27) wrote a plan, asked for confirmation, made no edits, and was archived by mistake (commit 7506d91f). Implement the whole task in one session, without asking. Working in increments inside the session is fine (AST, then parser and formatter, runtime, validator plus migration, flipping bare optional reads to `E_VALIDATE`, tests, docs), as long as everything is green before the final state. `.jaiph/**` needs no migration for this task: no `.jaiph` program uses optional fields.

Depends on the `T?` suffix task. Today an absent optional field silently reads as `""`, so a missing string and a present `""` look the same. Optional records and arrays can't be used as typed values (`"meta" is optional; read it as text or make it required`). New model: **`T?` is a static type.** An optional value can be stored or returned as it is. Every other use turns it into a definite value with `??` and a default of type `T`. **Anything else is a compile error.** There is no null, no narrowing, no `exists`, no `.?`, and no implicit `""`. Optional *parameters* and entry arguments are the next task.

```jaiph
type User = { name: string? }
type R = { title: string, user: User?, verdict: "pass" | "fail"?, tags: [string]?, meta: { owner: string }? }

def pick_name(r: R): string? {
  return r.user.name                 # optional chain → string?; allowed because the return type is optional
}

export def main() {
  const r = load()
  const name = r.user.name           # const carries string?
  log "hello ${name ?? "Josh"}"
  log "hello ${r.user.name ?? "Josh"}"
  const n = pick_name(r)             # string?
  if r.verdict ?? "pass" == "fail" { … }
  for t in r.tags ?? [] { … }
  const m = r.meta ?? { owner: "nobody" }   # m: { owner: string }
  const copy = { title: r.title, user: r.user }   # optional field of a literal: passed as is
  log "${r}"                         # whole record: absent fields omitted, no ?? needed
}
```

### Rules

1. **Optional sources** have type `T?`:
   - a field path in which **any** segment is optional. This is map semantics: `r.user.name` is `string?` when `user` or `name` is optional, and it is absent when any segment along the way is absent. No `.?` operator.
   - a `const` bound from an optional source
   - a call to a def declared `: T?`
   - a `for` iterator's field paths, by the same rule
2. **Optional slots** accept a `T?` value as it is, carrying absence:
   - a `const` initialiser
   - the value of an optional field in a record literal; an absent value omits the key
   - `return` in a def declared `: T?`
3. **Every other use needs `??`.** That covers `${…}` in any orchestration string, `if` / `match` subjects, call arguments (until the next task adds optional parameters, every parameter is a required slot), `return` in a def without `?`, `send` payloads, required record-literal fields, `for` sources, and `stdin`. A bare use is `E_VALIDATE "<path>" is optional; write <expr> ?? <default>`, which replaces today's `read it as text or make it required` and `make it required to iterate it` messages. Interpolating or passing a **whole** definite record (`${r}`, `f(r)`) is not a use of its optional fields.
4. **`<optional expr> ?? <default>`** has the definite type `T`, the declared one rather than the default's. `r.verdict ?? "pass"` keeps the enum type, and `r.meta ?? {…}` is a record. Errors, `E_VALIDATE` at the `??` column:
   - the left side is definite: `"<path>" is never missing; remove ?? and its default`
5. **Defaults:** a literal (`""`, `"pass"`, a number, `true` / `false`, `[]`, `[ … ]`, `{ … }`) or a bare name of a definite binding. A call, a prompt, an inline script, a nested `??`, or a parenthesised `(a ?? b).x` is `E_PARSE ?? default must be a literal or a name`. The default must be assignable to `T` under the existing assignability rules: an enum default must be one of its members, `[]` fits any array, and a record literal has exactly the declared fields. A mismatch uses the existing message, prefixed `default for "<path>": `.
6. **Precedence:** `??` binds tighter than `==`, `!=`, `=~`, and `!~`.
7. **Inside `${…}`,** a string-literal default parses: `"hi ${r.name ?? "anon"}"` and `"${name ?? ""}"`. The strict-interpolation task already made every `${` either a valid form or `E_PARSE`. Add `${<optional expr> ?? <default>}` (single spaces around `??`) to its list of valid forms, and keep `\$` escapes working inside a default string. Test an escaped `\"` and a `}` inside the default.
8. **Def return type `: T?`.** `def f(): T?` is allowed. In the body, `return` may give a `T?` or a `T`. If the body ends without `return`, that is the existing rule for typed defs; keep it.
9. **Runtime:** represent absence explicitly, never as `""`. For example, use a per-scope absent set or a sentinel distinct from every string, carried through const bindings and `: T?` returns (`StepResult.returnRecord` or the equivalent gains an absent flag). A path walk returns absent at the first absent segment. `??` yields the default when the value is absent, and otherwise the stored value. Record and array defaults are built with `src/runtime/kernel/build-literal.ts`. Field presence uses own-property checks (`Object.hasOwn`), never `in`.
10. **Formatter:** emits `a ?? b` and `): T?` with single spaces, and round-trips. `jaiph graph` shows expression text unchanged.

### Migration in the same commit

Rewrite every bare use of an optional value (`if r.name == ""`, `${r.opt}`, …) in `src/**/*.test.ts` jh snippets, `test-fixtures/`, `e2e/`, `.jaiph/*.jh`, `docs/`, and `plugins/*/test/fixtures/`. `jaiph compile .jaiph` and `jaiph test .jaiph` must pass.

### Acceptance

- Validator tests with line and column for every error in rules 3–5, including each use position in rule 3, plus positive tests for each slot in rule 2, each default kind in rule 5, map chaining through one and two optional segments, and `: T?` returns. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests, each with the value absent and present:
  - string, enum, array (`for` over `[]` runs zero times), and record defaults
  - a chained `r.user.name` with `user` absent, with `user` present and `name` absent, and with both present
  - an optional value through a const
  - a `: T?` def returning absent and present, used with `??` at the call site
  - an absent value in an optional literal field omitting the key
  - `${r}` still omitting absent fields
- **Presence matrix** (a table-driven runtime test, run on the typed-script path, the `prompt … returns` path (mocked), and the typed entry-argument path). For each optional field type `string?`, `number?`, `boolean?`, `"a" | "b"?`, `[string]?`, and `{ x: string? }?`, with defaults `"D"`, `7`, `true`, `"b"`, `["d"]`, and `{ x: "d" }`:
  - **present-empty input** (`""`, `0`, `false`, `"a"`, `[]`, `{}`): `f ?? default` yields the **stored value**, never the default. In particular, `{"name":""}` gives `""`, `[]` iterates zero times without using the default, and `{}` is a present record.
  - **present non-empty input:** yields the stored value.
  - **key absent (`{}`):** yields the default.
  - **`null` (`{"f":null}`):** yields the default; null means absent.
  - **nested `{"f":{"x":null}}`:** `f` is present, and `f.x ?? "d"` gives `"d"`.
  - **required twins** (`string`, `[string]`, `{ x: string? }`): `""`, `[]`, and `{}` are accepted with no runtime error, while absent or `null` fails with `missing required field "f"`.
  - **elements:** a `null` array element is always a type error (`f[0] expected string, got null`).
  - **canonical JSON:** `${r}` keeps present-empty values (`{"f":""}`, `{"f":[]}`, `{"f":{}}`) and omits absent or null ones.

  Today's behavior already matches these rules at the parse and canonical-JSON level (verified on 2026-12-06 against `dist/`). The new part is that a read through `??` must tell present-empty and absent apart.
- Formatter round-trip tests, and parser tests for rule 7.
- Docs:
  - `design/2026-12-05-typed-records.md`: replace the rows "Reading an absent optional field" and "Optional record or array fields", and add a dated note.
  - `docs/language.md`: dot-notation row, the `for` "Not iterable" row, and a new "Optional values" subsection with the example above.
  - `docs/grammar.md`: EBNF for `??` and `: T?`, and validation catalog rows.
  - `docs/spec-typed-records.md`: one paragraph on why use-site defaults beat null or narrowing.
  - `docs/jaiph-skill.md`: add an authoring-mistake bullet, "using an optional value without `??`". Then run `npm run build` to regenerate `src/runtime/embedded-assets.ts`.
- CHANGELOG under Unreleased, marked **Breaking**, with a before/after snippet.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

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
