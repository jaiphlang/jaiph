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

## Typed records 1/9: one type grammar and one runtime checker with nesting, arrays and optional fields #dev-ready

Generalise the `returns` schema grammar into the type grammar that every later typed-records task builds on. The full design is `design/2026-12-05-typed-records.md` (sections "Type declarations", "Leaving the program", "One type grammar, one validator"). This task changes no syntax outside the `returns "…"` string.

### Current behavior

- `src/prompt-schema.ts` parses `{ field: type, … }` where a field type is a scalar (`string` / `number` / `boolean`), a string enum, or an array of records one level deep (`[{ a: string }]`). A record inside a record, `[[…]]`, an array of scalars, and optional fields are rejected.
- `src/runtime/kernel/schema.ts` `validateSchema` checks a parsed object against those fields and returns one error string. Unknown keys are accepted. `describeSchema` describes the shape to the agent.
- `node-workflow-runtime.ts` stores the agent's raw JSON source (`extracted.source`) in the capture variable.

### Required behavior

1. `src/prompt-schema.ts` exports a recursive type AST and a parser for this grammar (it stays a layer-0 leaf: no imports, no I/O):

   ```
   type_expr = scalar | enum | record | array | type_ref
   scalar    = "string" | "number" | "boolean"
   enum      = STRING { "|" STRING }
   record    = "{" [ field { sep field } [ sep ] ] "}"      sep = "," | newline
   field     = IDENT [ "?" ] ":" type_expr
   array     = "[" type_expr "]"
   type_ref  = TYPE_NAME | IDENT "." TYPE_NAME             TYPE_NAME starts uppercase
   ```

   The parser returns `type_ref` nodes unresolved; resolution is the caller's job. A `returns "…"` string must be a record at the top level and must not contain a `type_ref` (`E_PARSE`, `type names are not allowed inside a returns string; declare the type and write returns Name`). Keep the existing error codes and messages for inputs that were already rejected for the same reason; new rejections are `E_PARSE` with a message that says what to change.
2. `src/runtime/kernel/schema.ts` exports one checker: `checkValue(value: unknown, type): { ok: true; value: RecordValue } | { ok: false; message: string }`.
   - Nesting to any depth. Error messages use the existing path format extended to depth (`changes[2].owner.name`).
   - Optional field: key absent or `null` means absent. A required field that is absent or `null` is an error.
   - Unknown keys are dropped from the returned value (not an error).
   - The returned value is canonical: keys in declared order, absent optionals omitted.
3. `canonicalJson(value, type): string` produces compact JSON in canonical order. Use it wherever a typed prompt capture is stored as text (the capture variable and the `${capture}_${field}` exports).
4. `describeSchema` describes nested records, arrays of any element type, and optional fields in plain words, one line per top-level field, nested parts inline.
5. Existing `validateSchema` callers move to `checkValue`. Remove `validateSchema` if nothing else uses it.

### Acceptance

- `src/prompt-schema.test.ts`: nested record, array of scalars, array of arrays, array of records with nested records, optional fields, trailing separators, newline separators, and every rejected form (empty enum, trailing `|`, unterminated brackets, `type_ref` inside a returns string) with code and message.
- `src/runtime/kernel/schema.test.ts`: depth-3 path in an error message, `null` vs absent for optional and required fields, unknown keys dropped, canonical key order, and `canonicalJson` byte output for a fixed input.
- Existing tests for flat schemas, enums and one-level arrays pass unchanged (messages included), apart from the stored capture text, which is now canonical JSON. Update those expectations deliberately.
- An e2e case (extend `e2e/tests/24_prompt_schema_types.sh` and `e2e/prompt_schema_types.jh`) where a mocked prompt with `returns "{ meta: { owner: string, tags: [string] }, note?: string }"` binds, and `${r.meta}` prints canonical JSON.
- `docs/language.md` `prompt` table (Typed `returns` row) describes the new grammar. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 2/9: top-level `type` declarations and `returns TypeName` #dev-ready

Add named, reusable, exportable type declarations and let prompts reference them. The full design is `design/2026-12-05-typed-records.md` ("Type declarations", "Formatter"). This task depends on the shared type grammar in `src/prompt-schema.ts` (recursive type AST with nested records, `[T]`, optional `?` fields and unresolved `type_ref` nodes). If that grammar is not in the tree yet, stop and report it instead of re-implementing it.

### Required behavior

1. **Syntax.** `[export] type TypeName = type_expr` at top level. A record may span lines. Grammar in `docs/grammar.md` gets a `type_decl` production next to `def_decl`.
2. **Contextual keyword.** `type` is **not** added to the reserved-keyword list. It starts a declaration only at top level when followed by `TYPE_NAME =`. `const type = "x"`, `def f(type)`, and a def named `type` keep working (add tests).
3. **Names.** `TYPE_NAME` must start with an uppercase letter: `type review = …` is `E_PARSE` (`type names start with an uppercase letter: Review`). Type names share the unified per-module namespace (`type Review` plus `def Review` is `E_PARSE`, same message style as other clashes). `type` inside a def body is `E_PARSE` (`type declarations are top-level only`).
4. **Resolution** (validator): every `type_ref` resolves to a local type or to `alias.Name` of an imported module's **exported** type. Unknown name is `E_VALIDATE` listing the types in scope. Non-exported is `E_VALIDATE` (`"Review" is not exported from module "lib"`). A cycle (`type A = { b: B }`, `type B = { a: A }`) is `E_VALIDATE` (`recursive type "A": A -> B -> A`).
5. **`returns TypeName`.** `const r = prompt "…" returns Review`, `returns lib.Review`, and the named-prompt form `prompt name(p) = "…" returns Review` accept an unquoted type reference (or any unquoted `type_expr`) in addition to the existing string. At runtime the resolved type is used for the schema instruction and for validation, exactly as a string schema is. The AST stores either the raw string or a type reference. Keep compile-time field checks working for `r.field` on both forms.
6. **Formatter** (`src/format/`): emits `type` declarations in source order with the other declarations. A record that fits on one line within the existing width rule stays on one line; otherwise one field per line with trailing commas. `returns Review` is emitted unquoted. The formatter never adds or removes annotations.
7. **Graph / labels** (`src/graph/`): a `type` declaration is not a node. Make sure graph build ignores it without error.

### Acceptance

- Parser tests (`src/parse/`, new `parse-type-decl.test.ts`): single-line and multi-line records, `export type`, contextual-keyword cases from item 2, and every `E_PARSE` case with exact line and column.
- Validator tests: unknown type, non-exported import, cycle of length 1 and 2, name clash, `returns lib.Review` across modules (`test-fixtures/compiler-txtar/validate-errors-multi-module.txt`).
- `test-fixtures/compiler-txtar/valid.txt` gains a module using `type` and `returns Review`. Refresh snapshots with `UPDATE_SNAPSHOTS=1`.
- `integration/format-roundtrip.test.ts` covers short and long record types (format is idempotent).
- An e2e test (new `e2e/tests/NNN_type_decl_returns.sh` with `.jh` / `.test.jh`) where a mocked prompt `returns Review` with a nested field binds and a field prints.
- `docs/grammar.md` (production + validation catalog rows; mind the 380-body-line cap enforced by `integration/docs-grammar-language-split.test.ts`) and `docs/language.md` (new "Type declarations" section; `returns` accepts a type reference) are updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 3/9: record values with static types, deep field access and enum-literal checks #dev-ready

Make a typed prompt capture a real, statically typed record value instead of JSON text with a field list. The full design is `design/2026-12-05-typed-records.md` ("The record value type", "Runtime representation"). Applies to every typed capture: `prompt … returns "{…}"`, `returns TypeName` if type declarations exist, and the builtin `module` record.

### Current behavior

- The validator tracks "typed prompt captures" in `src/transpile/validate-step-ctx.ts` / `validate-def-scope.ts`: a set of names plus their flat schema fields. Only `IDENT.IDENT` field access parses (`src/parse/workflow-return-dotted.ts` and friends).
- At runtime the capture is a JSON string in `scope.vars`. `resolveSubjectValue` and `${var.field}` interpolation in `src/runtime/kernel/node-workflow-runtime.ts` `JSON.parse` it on every read.
- `const r2 = r` desugars to `"${r}"`, so `r2` is a plain string.

### Required behavior

1. **Static types in the validator.** Replace the typed-capture bookkeeping with one map from binding name to static type (`string` or a resolved type from `src/prompt-schema.ts`). Every existing typed-capture rule reads from it.
2. **Deep field access.** `r.a.b.c` parses and is checked segment by segment wherever `IDENT.IDENT` is accepted today: `${…}` in strings, bare in `return`, call arguments, `if` and `match` subjects, match arm bodies. An unknown segment is `E_VALIDATE` naming the type's fields at that level. Access through an array (`r.list.x`) is `E_VALIDATE` (`"list" is an array; index access is not supported`).
3. **Reading fields.** A scalar or enum field reads as text (`number` as JSON number text, `boolean` as `true` / `false`). A record or array field is a record value of that type and widens to canonical JSON in string contexts. An absent optional field reads `""`. Reaching through, binding, or passing an **optional** record / array field is `E_VALIDATE` (`"opt" is optional; read it as text or make it required`).
4. **Enum literal checks.** In `if s == "x"` / `!=` where `s` is an enum-typed field, the literal must be one of the enum's values. In `match` on an enum field, every string arm must be one of them. Violations are `E_VALIDATE` listing the allowed literals. Regex comparisons and regex arms are not checked.
5. **Whole-record subjects.** `if r == "…"`, `if r =~ /…/`, and `match r { … }` where `r` is a record or array are `E_VALIDATE` (`compare a field of "r", not the whole record`).
6. **`const r2 = r`** keeps the record type when `r` is a record (also `const f = r.meta` for a required record field). String sources keep today's behaviour.
7. **Runtime.** `Scope` gains `records: Map<string, RecordValue>`. A name lives in exactly one of `vars`, `handles`, `records`. Typed captures bind there (the `${capture}_${field}` string exports stay, derived at bind time). Field reads walk the stored value; no `JSON.parse` on read. `${r}` and every place a string is expected (script args, `stdin`, `send` payload, untyped `return`, string params) use `canonicalJson` from `src/runtime/kernel/schema.ts` (add a minimal one if it does not exist yet: compact JSON, keys in declared order).

### Acceptance

- Validator tests for items 2–6, each with the exact message: unknown segment at depth 1 and 3, through-array access, optional record field reach-through, bad enum literal in `if` and in `match`, regex on enum field allowed, whole-record `if` / `match`, `const r2 = r` keeps field access legal.
- Runtime tests (`src/runtime/kernel/node-workflow-runtime.*.test.ts`): deep field read, `${r}` canonical bytes, record passed as a script argument arrives as canonical JSON, `const r2 = r` then `r2.a.b`, and a test that fails if field reads re-parse JSON (for example: a spy on `JSON.parse`, or a record whose stored source text differs from its canonical form).
- `module.dir` and friends behave exactly as before (existing tests green).
- `e2e/dot_notation.jh` / `.test.jh` extended with a nested field and an enum `if`.
- `docs/language.md` Value types table gains a `record` row; the `if` / `match` subject rows and the Dot-notation row describe deep access and enum checks. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 4/9: `expr as T` converts text to a record and fails on mismatch #dev-ready

Add the explicit, fallible conversion from text to a typed record. The full design is `design/2026-12-05-typed-records.md` ("`as T`"). Requires the recursive type grammar and `checkValue` / canonical JSON in `src/runtime/kernel/schema.ts`, and record values in scope (`Scope.records` plus static types in the validator). If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `as type_expr` is a postfix on the outermost expression of a `const` right-hand side or a `return` value: `const r = load() as Config`, `return raw as Review`, `const ok = check() as { ok: boolean }`. `as` anywhere else (inside `${…}`, call args, `if` subjects, `send` payloads) is `E_PARSE` (`"as" is only allowed on a const value or a return value`). `as` is already used by `import … as`; it is not added to the reserved list for identifiers.
2. **Operand.** Must be string-typed: a call to a script, an inline script, a call to an untyped def, an identifier bound to a string, a string literal, or a `match` expression. An operand that is already a record is `E_VALIDATE` (`already Review; "as" converts text`). `prompt … as T` is `E_PARSE` (`use "returns T" on a prompt; it also tells the agent the shape`).
3. **Runtime.** The operand's text, trimmed, must be exactly one JSON value matching `T`. No fenced-block or prose extraction (that stays specific to prompts). A mismatch fails the step with `as Review: <message from checkValue>`; invalid JSON fails with `as Review: not valid JSON: <parser message>`. Not retried. On success the binding is a record of type `T` in `Scope.records` (for `const`) or the def's return value (for `return`; see the typed-def-return task, and until that exists an untyped def returns the canonical JSON text).
4. **Error handling.** `const r = load() as Config catch (e) { … }` and `recover` treat a conversion failure like any failed step, and `e` carries the message from item 3.
5. **Formatter** emits `<expr> as <type>` with single spaces, and long inline record types are laid out like type declarations.

### Acceptance

- Parser tests: every allowed position, every rejected position with line and column, `prompt … as T`.
- Validator tests: record operand rejected, script / def / identifier / literal / match operands accepted, field access on the result is checked statically.
- Runtime tests: valid JSON binds; extra keys dropped; trailing prose fails (no extraction); invalid JSON message; schema mismatch message with a nested path; `catch` receives the message; `recover` retries the producer and succeeds on the second attempt.
- An e2e test (new `e2e/tests/NNN_as_conversion.sh`) where a script prints JSON, `as` binds it, and a nested field is logged; plus a failing case asserting the exit code and message.
- Round-trip formatter test. `docs/language.md` (`const` and `return` rows plus a short `as` section) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 5/9: def return types `def name(params): T` #dev-ready

Let a def declare the record type it returns, checked at compile time, so callers get typed values. The full design is `design/2026-12-05-typed-records.md` ("`def name(params): T`"). Requires record values with static types in the validator and `Scope.records` at runtime, and `expr as T`. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `def name(params): type_expr {` (also with `export`, and for nested defs). The `def_decl` production in `docs/grammar.md` gains `[ ":" type_expr ]` between `)` and `{`. `Def` in `src/types.ts` gains `returnType?`.
2. **Return checks.** In a def with a return type, every `return` — including a `return` inside `catch` / `recover` bodies that returns from the def — must be statically that type (structural equality as defined in the design doc). A string-typed return is `E_VALIDATE` (`def "x" returns Review, got string; convert with "as Review"`). A record of a different shape is `E_VALIDATE` naming the first differing field. A bare `return` with no value is `E_VALIDATE`.
3. **Definite return.** A step list definitely returns if it contains a top-level `return` or `fail`, or an `if` with an `else` where every branch definitely returns. A typed def that can finish without returning is `E_VALIDATE` (`def "x" declares : Review but can finish without returning one`) at the def's line.
4. **Callers.** `const r = typed()` and `alias.typed()` bind a record of type `T` (validator static type and `Scope.records`). `async typed()` is `Handle<T>`; resolving it (every existing force site) yields the record. Passing `typed()`'s result into string positions widens to canonical JSON.
5. **Runtime.** `StepResult` gains `returnRecord`. A typed def sets it, `executeSteps` / call sites propagate it like `returnValue`, and `recover` / `catch` return propagation carries it. An entry def's typed return is written to the return file as canonical JSON.
6. **Untyped defs** are unchanged.
7. **Formatter** emits `def name(a, b): Review {`.

### Acceptance

- Parser tests for the header form (with and without params, `export`, nested, imported-type reference) and malformed forms (`def f():`, `def f() Review {`) with line and column.
- Validator tests: string return, wrong-shape return, return inside `catch`, missing return on one `if` branch, `fail` as a terminating step, cross-module typed call with field access.
- Runtime tests: record propagates through `return`, through `async` + resolve, through `catch` return, and to the entry return file as canonical JSON.
- An e2e test (new `e2e/tests/NNN_typed_def_return.sh`) chaining prompt `returns` → typed def → caller field access → script argument.
- Round-trip formatter test. `docs/language.md` (def section and `return` rules) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 6/9: typed def parameters, checked at call sites and at entry #dev-ready

Let def parameters declare record types. Calls are checked at compile time; text arriving from outside (CLI, `serve`, MCP) is parsed at entry. The full design is `design/2026-12-05-typed-records.md` ("Typed parameters"). Requires record values with static types and `expr as T` semantics (`checkValue` in `src/runtime/kernel/schema.ts`). If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `def apply(r: Review, note) { … }`. An unannotated parameter is `string`. `Def.params` keeps names and gains a parallel type list (or becomes `{ name, type? }[]`; update all users). Named prompts' params stay untyped (a typed prompt param is `E_PARSE`, `prompt parameters are text`).
2. **Call sites.** For each argument bound to a typed parameter the argument's static type must match (structural equality). A string argument is `E_VALIDATE` (`argument "r" of "apply" is Review, got string; convert first: const r = x as Review`). A record argument to an untyped parameter widens to canonical JSON (allowed). Applies to direct calls, `alias.` calls, `async` calls, and channel route targets once channels are typed.
3. **Inside the def** the parameter is a record binding with static type `T` (field access checked).
4. **Entry defs.** When a typed-parameter def is the run target (`jaiph run file.jh args…`, `serve` HTTP runs, `jaiph mcp` tool calls), the runtime parses each typed argument with `as` semantics before the first step. A failure exits non-zero with `argument "r": <message>` and runs no step (no step events beyond the run start / failure).
5. **Formatter** emits `def apply(r: Review, note)`.

### Acceptance

- Parser and validator tests for every case in items 1–3, with messages.
- Runtime tests: record param field access; widening to an untyped param; entry parse success and failure through `runNamedDef` (or the equivalent entry function).
- CLI e2e: `jaiph run file.jh '{"status":"approve","changes":[]}'` succeeds and `jaiph run file.jh 'nope'` fails with the message and a non-zero exit.
- An MCP or serve integration test (`integration/mcp-server.test.ts` or `integration/serve-server.test.ts`) asserting that a malformed typed argument fails the call with the message.
- Round-trip formatter test. `docs/language.md` and `docs/grammar.md` updated; `docs/cli.md` / `docs/mcp.md` / `docs/serve.md` mention that typed params take JSON text. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 7/9: validate test mocks against declared types #dev-ready

A mock must not drift from the real shape. The full design is `design/2026-12-05-typed-records.md` ("Tests and mocks"). Requires typed prompt captures as records and `checkValue` in `src/runtime/kernel/schema.ts`; `as T` and typed def returns if they exist in the tree.

### Required behavior

1. A `mock prompt` response (queued string, queued const, or `mock prompt { … }` arm) consumed by a prompt with `returns T` is checked against `T` when it is consumed, using the same extraction and `checkValue` path as a live reply, and fails the test with the same message plus the mock's source line (`mock prompt at line N: …`).
2. A mocked def or script (`src/runtime/kernel/mock.ts`, `runtime-mock.ts`, `node-test-runner.ts`) whose real target declares a return type `: T` must produce a value matching `T`; same failure format. A mock whose output is consumed by `as T` already goes through `as`, so no extra check is needed there; add a test proving it.
3. Out of scope: compile-time checking of mock strings. Which prompt consumes which queued mock is only known at runtime, so all checks happen at consumption.

### Acceptance

- `node-test-runner` tests: valid typed mock passes; mock missing a required field fails with the field path and mock line; pattern-arm mock validated; untyped prompt mock unchanged.
- A mocked typed def returning a wrong shape fails; one returning the right shape passes.
- `e2e/prompt_schema_types.test.jh` gains a negative test asserting the failure (use the existing expected-failure pattern in the test DSL, or an e2e shell test asserting the exit code and message).
- `docs/testing.md` documents the rule. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 8/9: typed channels `channel name: T -> routes` #dev-ready

Give channel payloads a type so `send` is checked at compile time and route targets receive records. The full design is `design/2026-12-05-typed-records.md` ("Where types are written"). Requires record values with static types and typed def parameters. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `channel findings: Finding -> analyst, reviewer` (routes optional as today: `channel findings: Finding`). `ChannelDef` gains `payloadType?`.
2. **Send.** `send x -> findings` requires `x` statically of the channel's type. A string payload is `E_VALIDATE` (`channel "findings" carries Finding, got string; convert first: const f = x as Finding`). Untyped channels are unchanged and accept a record by widening to canonical JSON.
3. **Routes.** Each route target's first parameter must accept the payload type (typed with the same type, or untyped, which receives canonical JSON). A typed first parameter of a different type is `E_VALIDATE`.
4. **Runtime.** The queued message keeps the record value; delivery binds it to the route target's typed parameter without re-parsing. The `inbox/NNN-<channel>.txt` audit copy stores canonical JSON.
5. **Formatter** emits `channel findings: Finding -> analyst, reviewer`.

### Acceptance

- Parser, validator and formatter round-trip tests for items 1–3 and 5.
- Runtime test: typed send delivered to a typed route target with field access; audit file content is canonical JSON.
- An e2e test (new `e2e/tests/NNN_typed_channel.sh`).
- `docs/inbox.md`, `docs/language.md` (`send`), and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 9/9: document typed records for users and agents #dev-ready

Publish user-facing documentation for typed records once the feature tasks have landed. The design is `design/2026-12-05-typed-records.md`; the reference pages (`docs/language.md`, `docs/grammar.md`) were updated by each feature task. Only document behaviour that is in the tree: check each feature (`type`, `returns T`, deep field access, `as T`, `def …: T`, typed params, mock validation, typed channels) with a compiling sample before describing it, and leave out anything not implemented.

### Required behavior

1. New explanation page `docs/spec-typed-records.md` (front matter like `docs/spec-async-handles.md`: `title`, `permalink: /spec-typed-records`, `diataxis: explanation`, `redirect_from`). Content: the two-zone model (static inside, checked at the border), `returns` vs `as`, canonical JSON when values leave the program, what is deliberately missing (record literals, mutation) and why. Summary-first and within the size rules in `integration/docs-structure.test.ts`. Link reference sections instead of restating rules (ADR `design/0003-docs-one-fact-one-owner.md`).
2. Add it to the Explanation section of the nav in `docs/_layouts/docs.html` (exactly once; `integration/docs-nav-structure-task7.test.ts`).
3. `docs/jaiph-skill.md`: a short section with one end-to-end example and the rules an agent writing Jaiph needs (`type`, `returns T`, `as T`, `: T`). Run `npm run build` so `src/runtime/kernel/embedded-assets.ts` is regenerated, and commit the regenerated file.
4. `docs/why-jaiph.md` "Strict structure around AI steps" mentions named types and `as` in one or two sentences.
5. Every code sample compiles (`integration/docs-sample-compile.test.ts`).
6. Set the design doc's **Status** to `shipped` and list anything that changed during implementation.

### Acceptance

- `integration/docs-*.test.ts`, `npm test`, and `npm run lint` pass.
- `src/runtime/kernel/embedded-assets.ts` matches `docs/jaiph-skill.md` after `npm run build` (no diff).
- CHANGELOG entry under Unreleased.
