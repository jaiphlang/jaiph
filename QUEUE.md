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

## Typed records 2/11: top-level `type` declarations and `returns TypeName` #dev-ready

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

## Typed records 3/11: record values with static types, deep field access and enum-literal checks #dev-ready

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

## Typed records 4/11: script result types `script name = … returns T` #dev-ready

Let a script declare the record type its stdout must parse into, the same way a prompt does with `returns`. Scripts and prompts are the only places text becomes a record; there is no conversion operator (no `as`). The full design is `design/2026-12-05-typed-records.md` ("Script results"). Requires the recursive type grammar plus `checkValue` / canonical JSON in `src/runtime/kernel/schema.ts`, and record values in scope (`Scope.records` plus static types in the validator). If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** An optional `returns type_expr` on every named script form:
   - `script load = 'cat config.json' returns Config` (single-line body: on the same line).
   - Multi-line bodies (`'''…'''` and fenced): `returns Config` on the line after the closing delimiter, exactly as named prompts place it after `"""`.
   - `script x use TOKEN = … returns T` (the `use` clause stays before `=`).
   - `import script "./load.py" as load returns Config` and `… as load use TOKEN returns Config` (`returns` after the optional `use` clause).
   - Nested script declarations inside a def accept it too.
   `type_expr` is a type name, `alias.Name`, or an inline type (`returns { ok: boolean }`); the string form `returns "{…}"` is accepted as on prompts.
   `ScriptDef` (and the script-import AST) gains `returns?`. Grammar productions in `docs/grammar.md` (`script_decl`, `import_script_stmt`) gain `[ returns_type ]`.
2. **Inline scripts** cannot declare a result type: `'…'(args) returns T` is `E_PARSE` (`name the script to declare its result type: script x = '…' returns T`).
3. **Runtime.** When the script exits 0, its trimmed stdout must be exactly one JSON value matching `T` — no fenced-block or prose extraction (that stays specific to prompts, because agents wrap JSON in prose and scripts should not). Invalid JSON fails the step with `script "load" returns Config: not valid JSON: <parser message>`; a shape mismatch with `script "load" returns Config: <message from checkValue>` (nested path). Not retried. A non-zero exit fails exactly as today, without parsing. Stderr is unaffected.
4. **Callers.** `const c = load()`, `alias.load()`, and `return load()` yield a record of type `T` (validator static type and `Scope.records`); field access is checked statically. `async load()` is `Handle<T>`; every existing force site resolves it to the record. In string positions the record widens to canonical JSON. `catch` / `recover` handle a parse failure like any failed step, and the binding carries the message.
5. **Pipelines.** A typed script's result is a record, not a byte stream: using it as a `stdin` producer or a non-final pipeline stage is `E_VALIDATE` (`script "load" returns Config; it cannot feed a pipeline`). As the final stage (`stdin x -> load()`) it is allowed and yields the record.
6. **No implicit text conversion.** A string never becomes a record anywhere else in the language. Keep that true: there is no `as`, and record-typed positions reject string-typed values (later tasks add those positions with a hint pointing at `returns`).
7. **Formatter** emits `returns T` as described in item 1 and lays out long inline record types like type declarations.

### Acceptance

- Parser tests for every form in item 1 (with exact placement rules and errors for a misplaced `returns`), and item 2, with line and column.
- Validator tests: field access on a typed script result; unknown field rejected; pipeline producer / middle stage rejected and final stage accepted; cross-module `import script … returns lib.Config`.
- Runtime tests: valid JSON binds and extra keys are dropped; trailing prose after the JSON fails (no extraction); invalid-JSON and nested-mismatch messages; non-zero exit fails without a parse message; `catch` receives the message; `recover` retries and succeeds on the second attempt; `async` + resolve yields the record.
- An e2e test (new `e2e/tests/NNN_script_returns.sh` with `.jh` / `.test.jh`) where a script prints JSON, a nested field is logged, and a failing case asserts the exit code and message.
- Round-trip formatter test (`integration/format-roundtrip.test.ts`). `docs/language.md` (scripts section and Value types) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 5/11: record literals, annotated consts, and one assignability check #dev-ready

Let programs build records directly: `const r = { status: "approve", changes: [] }`, with fields that may hold calls and prompts. A string never becomes a record; literals are how records are made inside a program. The full design is `design/2026-12-05-typed-records.md` ("Record literals", "Assignability"). Requires the recursive type grammar in `src/prompt-schema.ts`, record values with static types in the validator and `Scope.records` at runtime, and canonical JSON. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** Record literal `{ field: value, … }` and array literal `[ value, … ]`, multi-line allowed, fields separated by `,` or newlines, trailing separator allowed. New `Expr` kinds (for example `record_lit` / `array_lit`) in `src/types.ts`. `{` at the start of a const / return value is a literal; make sure this does not collide with any existing `{` use (blocks, `${`, triple-quoted bodies) and add tests for the boundaries.
2. **Positions.**
   - `const` right-hand side and `return` value: any literal.
   - Call argument, `send` payload: **data literals only** (no calls or prompts anywhere inside). A producing field there is `E_PARSE` (`bind the call to a const first; calls cannot be nested inside call arguments`).
   - Not allowed in `${…}`, `if`, or `match` subjects (`E_PARSE`).
3. **Field values.**
   - Data: string literal (with `${…}`), number literal, `true` / `false`, bare identifier, dotted field reference (`r.a.b`), nested record or array literal.
   - Producing (only in `const` / `return` literals): a def or script call, an inline script, an inline or named prompt with or without `returns`, a `match` expression. `async` in a field is `E_PARSE`. A `prompt … returns T` in a field satisfies the capture rule.
4. **Annotated const.** `const r: type_expr = value`. Purely a compile-time check: the value must be assignable to the type, and the binding gets that type. Works with any value, not only literals (for example `const r: Review = review_diff(d)`). A string-typed value for a record type is `E_VALIDATE` (`"r" is Review, got string; text becomes a record only through a prompt or script that declares returns Review`).
5. **Types of literals.** Without an expected type a literal gets its own anonymous type, and plain string literals keep string-literal types (`"approve"`), so they can later fill enum fields. `"${x}"` is `string`. A producing field has the type of what it produces (record for typed defs / scripts / prompts, else `string`). With an expected type (annotated const now; typed def returns, typed params and typed channels when they exist), the literal is checked against it: required fields present, no extra fields, values assignable. Errors name the field path (`changes[1].note: expected string, got number`).
6. **One assignability check.** Add a single compiler module (for example `src/transpile/type-assign.ts`) implementing the table in the design doc's "Assignability" section: scalars, string-literal types into `string` / enums, enum subset into enum or `string`, exact-field records with optional fields, arrays, and `[]` into any array type. Every typed position uses it; later tasks (def return types, typed params, typed channels) are required to call it, so give it a small, documented API and full unit tests.
7. **Runtime.** Build the value field by field, in source order, nested literals depth-first. Producing fields force output handles (a field is a force site; a record never holds a handle). If a field fails, later fields do not run and the step fails with the field path prefixed to the error (`responses.agent2: prompt returned invalid JSON`). The finished value is stored in canonical form in `Scope.records`; data fields are not validated again at runtime.
8. **`catch` / `recover`** on a step whose value is a literal are `E_PARSE` (`bind the call to its own const to handle its failure`).
9. **Formatter** lays out literals like record types: one line if it fits the existing width rule, otherwise one field per line with trailing commas; `const r: T = …` with single spaces. Round-trip must be idempotent.

### Acceptance

- Parser tests: every position in item 2 (accepted and rejected, with line and column), every field-value form in item 3, multi-line and trailing separators, `{` boundary cases from item 1, `catch` / `recover` rejection.
- `type-assign` unit tests covering every row of the assignability table, including negatives.
- Validator tests: annotated const success and failure; unannotated literal later passed into an enum position via `const r2: Review = r`; `"${x}"` into an enum field rejected; extra and missing fields; nested path in messages; untyped call into a record field position rejected under an annotation.
- Runtime tests: data literal canonical bytes; the `responses` example from the design doc with mocked prompt and def (both fields bound, nested field read); field failure stops later fields (assert a later script did not run) and carries the path; output handle forced in a field.
- An e2e test (new `e2e/tests/NNN_record_literals.sh` with `.jh` / `.test.jh`) building a literal with a prompt field and a script field, then passing it to a script as canonical JSON.
- `integration/format-roundtrip.test.ts` covers short and long literals.
- `docs/language.md` (`const`, `return`, Value types, a "Record literals" section) and `docs/grammar.md` (productions and validation catalog; mind the 380-body-line cap in `integration/docs-grammar-language-split.test.ts`) updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 6/11: def return types `def name(params): T` #dev-ready

Let a def declare the record type it returns, checked at compile time, so callers get typed values. The full design is `design/2026-12-05-typed-records.md` ("`def name(params): T`"). Requires record values with static types in the validator and `Scope.records` at runtime, typed results from `prompt … returns T` and `script … returns T`, and record literals with the shared assignability module. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `def name(params): type_expr {` (also with `export`, and for nested defs). The `def_decl` production in `docs/grammar.md` gains `[ ":" type_expr ]` between `)` and `{`. `Def` in `src/types.ts` gains `returnType?`.
2. **Return checks.** In a def with a return type, every `return` — including a `return` inside `catch` / `recover` bodies that returns from the def — must be assignable to that type (design doc "Assignability"; call the shared assignability module added with record literals, for example `src/transpile/type-assign.ts`). A record literal in a `return` is checked against `T` contextually. A string-typed return is `E_VALIDATE` (`def "x" returns Review, got string; text becomes a record only through a prompt or script that declares returns Review`). A record of a different shape is `E_VALIDATE` naming the first differing field. A bare `return` with no value is `E_VALIDATE`.
3. **Definite return.** A step list definitely returns if it contains a top-level `return` or `fail`, or an `if` with an `else` where every branch definitely returns. A typed def that can finish without returning is `E_VALIDATE` (`def "x" declares : Review but can finish without returning one`) at the def's line.
4. **Callers.** `const r = typed()` and `alias.typed()` bind a record of type `T` (validator static type and `Scope.records`). `async typed()` is `Handle<T>`; resolving it (every existing force site) yields the record. Passing `typed()`'s result into string positions widens to canonical JSON.
5. **Runtime.** `StepResult` gains `returnRecord`. A typed def sets it, `executeSteps` / call sites propagate it like `returnValue`, and `recover` / `catch` return propagation carries it. An entry def's typed return is written to the return file as canonical JSON.
6. **Untyped defs** are unchanged.
7. **Formatter** emits `def name(a, b): Review {`.

### Acceptance

- Parser tests for the header form (with and without params, `export`, nested, imported-type reference) and malformed forms (`def f():`, `def f() Review {`) with line and column.
- Validator tests: string return (with the hint), wrong-shape return, return inside `catch`, missing return on one `if` branch, `fail` as a terminating step, cross-module typed call with field access.
- Runtime tests: record propagates through `return`, through `async` + resolve, through `catch` return, and to the entry return file as canonical JSON.
- An e2e test (new `e2e/tests/NNN_typed_def_return.sh`) chaining prompt `returns` → typed def → caller field access → script argument.
- Round-trip formatter test. `docs/language.md` (def section and `return` rules) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 7/11: typed def parameters, checked at call sites and at entry #dev-ready

Let def parameters declare record types. Calls are checked at compile time; text arriving from outside (CLI, `serve`, MCP) is parsed at entry. The full design is `design/2026-12-05-typed-records.md` ("Typed parameters"). Requires record values with static types, record literals with the shared assignability module, and `checkValue` in `src/runtime/kernel/schema.ts`. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `def apply(r: Review, note) { … }`. An unannotated parameter is `string`. `Def.params` keeps names and gains a parallel type list (or becomes `{ name, type? }[]`; update all users). Named prompts' params stay untyped (a typed prompt param is `E_PARSE`, `prompt parameters are text`).
2. **Call sites.** For each argument bound to a typed parameter the argument must be assignable to the parameter type (design doc "Assignability"; call the shared assignability module added with record literals). A data record literal argument is checked against the parameter type contextually. A string argument is `E_VALIDATE` (`argument "r" of "apply" is Review, got string; text becomes a record only through a prompt or script that declares returns Review`). A record argument to an untyped parameter widens to canonical JSON (allowed). Applies to direct calls, `alias.` calls, `async` calls, and channel route targets once channels are typed.
3. **Inside the def** the parameter is a record binding with static type `T` (field access checked).
4. **Entry defs.** When a typed-parameter def is the run target (`jaiph run file.jh args…`, `serve` HTTP runs, `jaiph mcp` tool calls), the runtime parses each typed argument with the strict script-result rule (trimmed text must be exactly one JSON value matching `T`, checked with `checkValue`) before the first step. A failure exits non-zero with `argument "r": <message>` and runs no step (no step events beyond the run start / failure). This is the one place outside prompts and scripts where text becomes a record, because the text comes from outside the program.
5. **Formatter** emits `def apply(r: Review, note)`.

### Acceptance

- Parser and validator tests for every case in items 1–3, with messages.
- Runtime tests: record param field access; widening to an untyped param; entry parse success and failure through `runNamedDef` (or the equivalent entry function).
- CLI e2e: `jaiph run file.jh '{"status":"approve","changes":[]}'` succeeds and `jaiph run file.jh 'nope'` fails with the message and a non-zero exit.
- An MCP or serve integration test (`integration/mcp-server.test.ts` or `integration/serve-server.test.ts`) asserting that a malformed typed argument fails the call with the message.
- Round-trip formatter test. `docs/language.md` and `docs/grammar.md` updated; `docs/cli.md` / `docs/mcp.md` / `docs/serve.md` mention that typed params take JSON text. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 8/11: validate test mocks against declared types #dev-ready

A mock must not drift from the real shape. The full design is `design/2026-12-05-typed-records.md` ("Tests and mocks"). Requires typed prompt captures as records and `checkValue` in `src/runtime/kernel/schema.ts`; typed script results and typed def returns if they exist in the tree.

### Required behavior

1. A `mock prompt` response (queued string, queued const, or `mock prompt { … }` arm) consumed by a prompt with `returns T` is checked against `T` when it is consumed, using the same extraction and `checkValue` path as a live reply, and fails the test with the same message plus the mock's source line (`mock prompt at line N: …`).
2. A mocked script whose real declaration has `returns T`, and a mocked def whose real declaration has `: T`, must produce a value matching `T` (scripts with the strict script-result rule: trimmed output is exactly one JSON value); same failure format, naming the mocked target and the mock's line. Implement in `src/runtime/kernel/mock.ts`, `runtime-mock.ts`, `node-test-runner.ts` as appropriate.
3. Out of scope: compile-time checking of mock strings. Which prompt consumes which queued mock is only known at runtime, so all checks happen at consumption.

### Acceptance

- `node-test-runner` tests: valid typed mock passes; mock missing a required field fails with the field path and mock line; pattern-arm mock validated; untyped prompt mock unchanged.
- A mocked typed script and a mocked typed def each fail on a wrong shape and pass on the right one.
- `e2e/prompt_schema_types.test.jh` gains a negative test asserting the failure (use the existing expected-failure pattern in the test DSL, or an e2e shell test asserting the exit code and message).
- `docs/testing.md` documents the rule. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 9/11: typed channels `channel name: T -> routes` #dev-ready

Give channel payloads a type so `send` is checked at compile time and route targets receive records. The full design is `design/2026-12-05-typed-records.md` ("Where types are written"). Requires record values with static types, the shared assignability module, and typed def parameters. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `channel findings: Finding -> analyst, reviewer` (routes optional as today: `channel findings: Finding`). `ChannelDef` gains `payloadType?`.
2. **Send.** `send x -> findings` requires `x` to be assignable to the channel's type (shared assignability module added with record literals); a data record literal payload is checked against it contextually. A string payload is `E_VALIDATE` (`channel "findings" carries Finding, got string; text becomes a record only through a prompt or script that declares returns Finding`). Untyped channels are unchanged and accept a record by widening to canonical JSON.
3. **Routes.** Each route target's first parameter must accept the payload type (typed with the same type, or untyped, which receives canonical JSON). A typed first parameter of a different type is `E_VALIDATE`.
4. **Runtime.** The queued message keeps the record value; delivery binds it to the route target's typed parameter without re-parsing. The `inbox/NNN-<channel>.txt` audit copy stores canonical JSON.
5. **Formatter** emits `channel findings: Finding -> analyst, reviewer`.

### Acceptance

- Parser, validator and formatter round-trip tests for items 1–3 and 5.
- Runtime test: typed send delivered to a typed route target with field access; audit file content is canonical JSON.
- An e2e test (new `e2e/tests/NNN_typed_channel.sh`).
- `docs/inbox.md`, `docs/language.md` (`send`), and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 10/11: `for` over arrays #dev-ready

Let `for` iterate array values element by element, with each element statically typed. The full design is `design/2026-12-05-typed-records.md` ("The record value type", rows `for` over an array and Indexing and length). Requires record values with static types (`Scope.records`), array types `[T]`, and record / array literals. If those are not in the tree, stop and report it.

### Current behavior

`for <iter> in <source> { … }` (`for_lines` step, `docs/language.md`) iterates the lines of a string variable. An unresolved async handle as the source is read as its opaque token (documented caveat in `docs/spec-async-handles.md`).

### Required behavior

1. **Array sources.** When the source is statically an array (`[T]`) — a record field (`r.changes`), a const bound to an array literal or a typed result, or a typed parameter — the loop binds each element in order. The source may be a bare identifier or a dotted field reference (deep access allowed).
2. **Element binding.** The loop variable has the element's static type: a record element is a record binding (field access checked statically inside the body); a scalar or enum element reads as its text, and an enum element keeps its enum type for `if` / `match` literal checks. Array-of-array elements are array bindings that can be iterated by a nested `for`.
3. **Edges.** An empty array runs zero iterations. `for` over a record (not an array) is `E_VALIDATE` (`"r" is a record; iterate one of its array fields`). `for` over an optional array field is `E_VALIDATE` (`"opt" is optional; make it required to iterate it`). A string source keeps today's line iteration exactly.
4. **Handles.** If the source is `Handle<[T]>` (async typed def or script), the loop resolves it first and iterates the array. Do not reproduce the string-handle caveat for typed handles.
5. **Indexing stays out.** `r.list[0]` is `E_PARSE` (`indexing is not supported; iterate with for`).
6. **Runtime.** Iterate the stored value in `Scope.records`; no JSON parsing. The loop variable is bound in the per-iteration scope the existing `for` uses (`records` for record / array elements, `vars` for scalar text).

### Acceptance

- Validator tests: array field, array literal const, typed param and typed def result as sources; field access on a record element checked (unknown field rejected); enum element literal check in `if`; record source and optional array rejected; indexing rejected with line and column.
- Runtime tests: order preserved; empty array; nested `for` over `[[string]]`; typed async handle source resolved; string source line iteration unchanged (existing tests green).
- An e2e test (new `e2e/tests/NNN_for_arrays.sh` with `.jh` / `.test.jh`) iterating `r.changes` from a mocked prompt and logging a field per element.
- `docs/language.md` (`for` section and the step table row) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 11/11: document typed records for users and agents #dev-ready

Publish user-facing documentation for typed records once the feature tasks have landed. The design is `design/2026-12-05-typed-records.md`; the reference pages (`docs/language.md`, `docs/grammar.md`) were updated by each feature task. Only document behaviour that is in the tree: check each feature (`type`, `prompt … returns T`, `script … returns T`, deep field access, record literals (including call and prompt fields), `const r: T`, `def …: T`, typed params, mock validation, typed channels, `for` over arrays) with a compiling sample before describing it, and leave out anything not implemented.

### Required behavior

1. New explanation page `docs/spec-typed-records.md` (front matter like `docs/spec-async-handles.md`: `title`, `permalink: /spec-typed-records`, `diataxis: explanation`, `redirect_from`). Content: the two-zone model (static inside, checked where text enters: prompts, scripts, entry arguments), why `returns` lives on declarations and there is no conversion operator, canonical JSON when values leave the program, what is deliberately missing (`as` / text-to-record conversion, mutation, `async` literal fields) and why. Summary-first and within the size rules in `integration/docs-structure.test.ts`. Link reference sections instead of restating rules (ADR `design/0003-docs-one-fact-one-owner.md`).
2. Add it to the Explanation section of the nav in `docs/_layouts/docs.html` (exactly once; `integration/docs-nav-structure-task7.test.ts`).
3. `docs/jaiph-skill.md`: a short section with one end-to-end example and the rules an agent writing Jaiph needs (`type`, `prompt/script … returns T`, record literals, `const r: T`, `def …: T`, typed params). Run `npm run build` so `src/runtime/kernel/embedded-assets.ts` is regenerated, and commit the regenerated file.
4. `docs/why-jaiph.md` "Strict structure around AI steps" mentions named types and typed script results in one or two sentences.
5. Every code sample compiles (`integration/docs-sample-compile.test.ts`).
6. Set the design doc's **Status** to `shipped` and list anything that changed during implementation.

### Acceptance

- `integration/docs-*.test.ts`, `npm test`, and `npm run lint` pass.
- `src/runtime/kernel/embedded-assets.ts` matches `docs/jaiph-skill.md` after `npm run build` (no diff).
- CHANGELOG entry under Unreleased.
