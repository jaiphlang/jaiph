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

## Typed records follow-up: fix three misleading diagnostics #dev-ready

Three typed-records error messages point the user the wrong way. Each fix is message-only; behaviour does not change.

### Required behavior

1. **`async` in a record literal field.** `const r = { a: async s() }` currently fails with `E_PARSE expected ':' after field "s" in record literal`. It must be `E_PARSE` `async is not allowed in a record literal field; bind it first: const h = async s()` at the `async` column.
2. **Bad typed entry argument.** `jaiph run file.jh 'nope'` for `export def main(r: R)` prints `argument "r": not valid JSON: …` and then `Run failed (exit 1) with no error output; inspect run_summary.jsonl …`. The second line contradicts the first. When the run failed on a typed entry argument, print only the argument message (and the exit code), not the "no error output" hint. Check the same path for `serve` and `jaiph mcp` responses.
3. **Unknown field wording.** `${r.nope}` says `field "nope" is not defined in the returns schema for "r"` even when `r` is a typed script capture, a record literal, a typed parameter, or a typed def result. Say `field "nope" is not defined on R for "r"` (type name, or `the record type` for an anonymous type), keeping the list of available fields.

### Acceptance

- Tests asserting each new message (parser test for 1, CLI test for 2 covering `jaiph run`, validator tests for 3 covering a script capture, a literal, a parameter, and a prompt capture).
- Update affected fixtures and snapshots in `test-fixtures/compiler-txtar/` (`UPDATE_SNAPSHOTS=1`).
- CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Breaking: strict `${…}` interpolation, and `\$` as the escape for a literal `$` #dev-ready

In an orchestration string, any `${…}` that is not a valid reference is printed as written: `log "a${ r.n }b"` prints `a${ r.n }b`, and the same goes for `${r.n-x}`, `${}`, `${r.}`, and `${r.list [0]}`. That is silent wrong output. There is also no way to write a literal `$` before `{`, `(`, a digit, or a name: `"cost $5"` is `E_PARSE log cannot use bare interpolation`. And `\${r.n}` prints `\x`, because `\"` is the only escape today. New rule: **every `${` must start a valid interpolation, otherwise it is a compile error. `\$` writes a literal `$`.**

### Rules

1. **Strings covered:** every orchestration string that is interpolated, `"…"` and `"""…"""` alike. That includes `log` / `logerr` / `logwarn` / `fail` messages, anonymous and named prompt bodies, `return` and `const` strings, call arguments, `send` payloads, match-arm result strings, and any other interpolated string the parser accepts. Find them all through `validateJaiphStringContent`, `validate-expr.ts`, `call-args.ts`, and `match-arms.ts`. Script bodies are **not** covered: bash `${var:-x}` and `${arr[0]}` stay bash. List the covered positions in `docs/grammar.md`.
2. **Valid interpolations:**
   - `${name}`
   - `${name.field…}`
   - the existing inline managed call `${ref(args)}`
   - whatever forms later tasks add (the optional-values task adds `${x ?? default}`)

   No whitespace is allowed inside the braces.
3. **Anything else after `${`** is `E_PARSE invalid interpolation "${…}"; write \${ for a literal ${`, reported at the `${` column. That covers spaces, operators, an empty `${}`, a trailing dot, a missing `}`, and a space before `[`. Indexing keeps its own message (`indexing is not supported; iterate with for`).
4. **Escape:** `\$` produces a literal `$` and is consumed, so `"\${HOME}"` gives the text `${HOME}`, `"cost \$5"` gives `cost $5`, and `"\$(date)"` gives `$(date)`. The bare-interpolation, command-substitution, and shell-fallback checks don't fire on an escaped `$`. All other backslashes keep today's rule: they stay as written, and `\"` remains an escape. Update the existing messages to suggest the escape. For example, `log cannot use bare interpolation; use ${n} instead of $n, or \$ for a literal $`.
5. **Runtime:** `interpolate` decodes `\$` to `$` after resolving references, so an escaped `${` is never resolved. As a defensive check, an unresolved `${` that reaches the runtime is an error, never literal output.
6. **Formatter:** keeps `\$` exactly as written and round-trips.
7. **Indexing error column (moved here from the diagnostics task):** the indexing check from commit d95bfefa reports the statement column for `log "v=${r.list[0]}"`, `const v = "${r.list[0]}"`, and `send "${r.list[0]}" -> ch` (column 1). Report the `${` column in every string position, as call arguments already do.

### Migration in the same commit

Fix every string that now fails, in `.jaiph/*.jh`, `e2e/`, `examples/` (if present), `docs/` code blocks, `src/**/*.test.ts` jh snippets, `test-fixtures/`, and `plugins/*/test/fixtures/`. Prompt bodies that show shell snippets are the likely cases. `jaiph compile .jaiph` and `jaiph test .jaiph` must pass, because the engineer loop runs from `.jaiph/`.

### Acceptance

- Parser tests with the exact line and column for each invalid form in rule 3, in at least `log`, a `"""` prompt body, a const string, a call argument, `send`, and a match-arm string, plus the indexing column cases in rule 7. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests: `\${HOME}`, `\$5`, `\$(date)`, a `\$` next to a real `${n}` in the same string, `\$` inside a `"""` prompt body (the agent sees `${HOME}`), and a bash script body with `${arr[0]}` and `${v:-d}` still compiling and running.
- Formatter round-trip test for `\$`.
- Docs: in the `docs/grammar.md` lexical rules, the escapes are now `\"` and `\$`; add the covered positions (rule 1) and validation catalog rows. Also update the `docs/language.md` string and interpolation section, and `docs/jaiph-skill.md`'s `$name` mistake bullet ("…or `\$` for a literal `$`"); then run `npm run build` to regenerate `src/runtime/embedded-assets.ts`. CHANGELOG under Unreleased, marked **Breaking**, with before/after examples.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: harden JSON ingress (prototype keys, numbers, NUL, extraction cost) #dev-ready

Text becomes a record in four places: `prompt … returns T` (`extractJson` + `checkValue`), `script … returns T` and typed entry / def arguments (`parseScriptResult` / `checkEntryArg`), and typed `mock def` values (`runtime-mock.ts`). All live in `src/runtime/kernel/schema.ts`. Parsing is native `JSON.parse`, so escapes, `\uXXXX`, deep nesting (1e6 levels: 95 ms, no stack issue) and 50 MB strings are handled correctly. Unknown keys are already dropped at every level, and the stored value is the canonical copy, not the raw text. The audit found five defects in what happens around the parse. Each was reproduced against `dist/`.

### Current behavior

1. **Inherited keys are treated as present.** `checkAt`, `canonicalize`, and `walkRecord` test fields with `name in obj`, which follows the prototype chain. `type T = { a: string, toString?: string }` compiles. A script printing `{"a":"x"}` then fails with `script "load" returns T: toString expected string, got function`, although the field is optional and absent. A required `constructor` gives the same wrong message instead of `missing required field`. Through `walkRecord`, an absent optional `toString` would read as the function's source text.
2. **A `__proto__` field silently vanishes.** `type T = { __proto__: { x: string } }` is accepted. The checked value comes out as `{}`, and `out.__proto__ = …` swaps that object's prototype. This only affects the local object, not `Object.prototype`, but the data is lost without an error.
3. **Overflowing numbers become `null`.** `{"n":1e400}` parses to `Infinity`, passes `typeof === "number"`, and canonical JSON emits `{"n":null}` for a required `number`. The spec says canonical JSON never contains `null`. `9007199254740993` silently becomes `9007199254740992`, which corrupts large IDs. `-0` becomes `0`, which is fine.
4. **NUL bytes fail late, with an internal message.** `{"a":"x\u0000y"}` is accepted. Passing `r.a` to a script then fails with Node's `The argument 'args[1]' must be a string without null bytes`. Lone surrogates (`"\ud800"`) are accepted and turn into U+FFFD when written as UTF-8, a silent change.
5. **`extractJson` is quadratic in line length.** For each `{` on a line, `balancedObjectEnd` scans to the end of the line. Timings on a line of N `{`: 8,000 takes 107 ms and 32,000 takes 1.7 s, so 1 MB would take about 30 minutes. A prompt-injected agent reply can hang the run.

### Required behavior

1. Use `Object.hasOwn` (or an equivalent own-property check) for every field lookup in `schema.ts`, `build-literal.ts`, and `runtime-mock.ts`. A grep for `" in "` on record values in `src/runtime/kernel/` and `src/type-world.ts` should find none left.
2. The compiler rejects the field names `__proto__`, `constructor`, and `prototype` in `type` declarations, inline types, `returns "{ … }"` strings, and record literals, with `E_VALIDATE field name "<name>" is reserved`. Even so, JSON input carrying those keys must not change any object's prototype (build checked records with `Object.defineProperty`, or with `Object.create(null)` objects converted at the end; pick one and test it).
3. A `number` field accepts only finite values: `Number.isFinite`, else `<where> expected a finite number`. An integer outside ±(2^53−1) is rejected with `<where> number <text> is outside the safe integer range; declare the field as string`. Detect that by checking `Number.isInteger(v) && !Number.isSafeInteger(v)`.
4. A `string` value or enum value containing U+0000 is rejected with `<where> contains a NUL character`. A value that is not well-formed UTF-16 (`!v.isWellFormed()`) is rejected with `<where> contains an unpaired surrogate`. Object keys are not checked, because unknown keys are dropped anyway.
5. `extractJson` runs in linear time per line, or caps its work. A 1 MB line of `{` and a 1 MB line of `{"a":` must finish in under 1 s, and the existing extraction tests must still pass. Acceptable approaches: one string-aware pass that records matching close positions, or a cap on the starting `{` positions tried per line (for example, the last 64), documented in a comment.
6. Every check above applies on all four ingress paths, through the shared `checkAt`. Prompt messages keep the `prompt response field "…"` wording, and script, entry, and mock messages keep the bare-path wording.

### Null (pin current behavior, no change)

The type language has no null type. In JSON input, a `null` record field means absent: allowed for `name?:`, and `missing required field` for a required field. A `null` array element or root is a type error (`expected string, got null`). Canonical JSON never emits `null`, because absent optionals are omitted. Add tests that pin each of these on the script path and the prompt path.

### Acceptance

- Unit tests in `src/runtime/kernel/schema.test.ts` (or a new `schema-hardening.test.ts`) for every item in Current behavior, each failing before the fix.
- A runtime test that a typed script with an absent optional `toString`-like field, but under an allowed name, still binds correctly. Also compile-error tests for the reserved names, with line and column, added to `test-fixtures/compiler-txtar/` and the snapshot refreshed.
- An e2e or runtime test: a typed script that prints `{"a":"x\u0000y"}` fails at the script step with the NUL message, not at a later call.
- A timing test for item 5, with a generous bound so it is not flaky.
- `docs/language.md` (typed returns / record section): add one short "What JSON is accepted" list covering finite numbers, the safe integer range, no NUL, null means absent, unknown keys dropped, and duplicate keys keep the last value. Add one row to the `docs/grammar.md` validation catalog for the reserved field names. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: `for` iterates arrays only; remove line iteration over strings #dev-ready

A string is always a string (`design/2026-12-05-typed-records.md`, Model). `for x in <string>` splitting on newlines is the last place the language silently turns text into structure, so it goes. `for` keeps its syntax and iterates **typed arrays only**: an array field (`r.changes`), an array-typed binding or parameter, or a `for` iterator whose element is itself an array. To loop over lines, a script declares `returns { items: [string] }` and prints JSON. There is no compatibility mode, no deprecation warning, and no flag.

### Current behavior

- `for x in s` where `s` is any string (const, untyped param, call capture, env var) iterates lines via `linesOfDelimitedString` (`src/runtime/string-lines.ts`), with `\r\n` normalised and a trailing empty line dropped.
- The AST kind is `for_lines`. `docs/language.md` section `## for — iterate lines of a string or elements of an array` (anchor `#for-iterate-lines-of-a-string`) documents both. e2e `e2e/tests/135_for_string_lines.sh` covers lines.

### Required behavior

1. The validator rejects a `for` whose source is not statically an array type: `E_VALIDATE for iterates arrays only; "<name>" is a string. Have the producing script or prompt declare returns { items: [string] } and iterate that`. The `"<name>" is a string` part reads `is a record` for a record and `is an optional array field` for `x?: [T]`, keeping today's wording for those two if it already exists. Report it at the source token's line and column. Untyped def parameters, untyped call captures, const strings, `${…}` strings, and env refs all count as strings.
2. Delete the runtime line path: `src/runtime/string-lines.ts`, its import and branch in `node-workflow-runtime.ts`, and its tests. The runtime keeps a defensive error if a non-array source ever reaches it.
3. Rename the AST kind `for_lines` → `for_each` everywhere (parser, validator, formatter, graph, runtime, tests, docs table).
4. Migrate every orchestration-level line loop in the repo in the same commit. The running engineer loop imports one of them, so the repo must never be in a state where `.jaiph/*.jh` fails to compile:
   - `.jaiph/docs_parity.jh`: `list_docs_md_paths` becomes `returns { paths: [string] }` and prints JSON (for example, a `python3'''` body using `json.dumps(sorted(glob.glob("docs/*.md")))` wrapped as `{"paths": …}`). `main` iterates `list.paths`, drops the `if path != ""` guard, and passes `${list.paths}` (or a joined string from a script) to `docs_overview`. `.jaiph/engineer.test.jh` must still pass, so update its mocks if they return the old text shape.
   - `plugins/vscode/test/fixtures/current.jh` and `plugins/zed/test/fixtures/current.jh`: change `for item in status` to iterate a typed array, and update the plugins' expected tokens or snapshots.
   - grep all `*.jh`, `*.test.jh`, docs code blocks, `src/**/*.test.ts` jh snippets, `e2e/**`, and `examples/` (if present) for orchestration `for … in` over a non-array, and migrate each. Do not touch `for` inside script bodies (bash or Python loops are fine).
5. `e2e/tests/135_for_string_lines.sh` becomes a negative test: compiling a `for` over a string fails with the message from item 1. Keep e2e coverage of the array form (`e2e/for_arrays.jh`).

### Acceptance

- Validator tests for each string source kind in item 1 (const string, untyped param, untyped call capture, interpolated string, env ref), plus record and optional-array sources, each with line and column. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- `jaiph compile .jaiph` succeeds, and `jaiph test .jaiph` passes.
- `docs/language.md`: the section becomes `## for — iterate the elements of an array`. Keep `{: #for-iterate-lines-of-a-string}` as a second anchor so inbound links still resolve, and show the script `returns { items: [string] }` pattern for line lists. Update the intro sentence at the top of the page ("loops over lines of text or elements of an array"), the AST table row, and `docs/grammar.md` (EBNF comment and validation catalog). Update `docs/jaiph-skill.md` if it mentions line iteration, then run `npm run build` to regenerate `src/runtime/embedded-assets.ts`. In `design/2026-12-05-typed-records.md`, change the `for` row, which says "keeps today's line iteration", and add a dated note.
- CHANGELOG under Unreleased, marked **Breaking**, with a before/after migration snippet.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: optional is a type suffix `T?`, replacing `name?: T` #dev-ready

Optionality gets one spelling in one place, the type: `name: string?`. Today a record field is written `name?: T`. This task changes only the **spelling** of optional record fields. Optional values flowing through the program, `??`, optional parameters, and optional returns come in the next tasks, which build on this one. Typed records are unreleased, so there is no compatibility form.

### Rules

1. A record field is optional when its type ends in `?`: `{ name: string?, verdict: "pass" | "fail"?, tags: [string]?, meta: Meta?, inner: { x: string }? }`. This applies in `type` declarations, inline types (`returns { … }`, typed params, typed channels, `const r: T`), and quoted `returns "{ … }"` strings. The shared type grammar lives in `src/prompt-schema.ts`, and the compiler and runtime both use it.
2. `?` is a suffix on the **whole** type of a slot. `"pass" | "fail"?` is an optional enum, and no parentheses are needed or accepted.
3. Errors, with line and column:
   - `name?: T`: `E_PARSE optional is written on the type: name: T?`
   - `[T?]`: `E_VALIDATE array elements cannot be optional`
   - `T??`: `E_PARSE`
   - `type X = T?` (an optional alias): `E_VALIDATE a type cannot be optional; write ? where the type is used`
4. The AST is unchanged where possible: `TypeField.optional` stays, and is set from the suffix. Runtime behavior is unchanged: absent or `null` input means absent, and canonical JSON omits absent fields. `describeSchema` still tells the agent `(optional)`.
5. The formatter emits `name: T?`. Old syntax doesn't format, because it fails to parse.

### Migration in the same commit

Rewrite every `name?:` record field in `src/**/*.test.ts` jh snippets, `test-fixtures/`, `e2e/`, `.jaiph/*.jh`, `docs/`, `design/2026-12-05-typed-records.md`, and `plugins/*/test/fixtures/` (plus plugin grammars if they highlight `?:`). `jaiph compile .jaiph` and `jaiph test .jaiph` must pass.

### Acceptance

- Parser and validator tests for rules 1–3, with line and column. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`). Formatter round-trip tests.
- Runtime tests unchanged except for spelling, and still green.
- `docs/language.md`, `docs/grammar.md` (EBNF), `docs/spec-typed-records.md`, the design doc (a dated note), and `docs/jaiph-skill.md` use `T?`; run `npm run build` to regenerate `src/runtime/embedded-assets.ts`. CHANGELOG entry under Unreleased, marked **Breaking**.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: optional values `T?` flow through the program; use them with `??` #dev-ready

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

## Breaking: optional parameters `name: T?` and strict entry arguments #dev-ready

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

Check every `.jaiph/*.jh` entry def and e2e program for runs launched with fewer arguments than declared, and mark those parameters optional (with `??` at their uses). `jaiph compile .jaiph` and `jaiph test .jaiph` must pass. The engineer loop runs from `.jaiph/`, so an entry def that starts failing with `missing argument` would stop it.

### Acceptance

- Parser and validator tests with line and column for rules 1, 2, 4, and 6. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests: an optional parameter absent, present, and omitted at the call; absence passed through two def calls; a record-typed optional parameter.
- Entry tests on `jaiph run`, MCP `tools/call`, and serve REST: a missing required argument fails with the message, a missing optional one is absent, and an explicit `""` behaves per rule 5.
- Docs: `docs/language.md` typed parameters; `docs/grammar.md` EBNF and validation catalog; the `docs/cli.md` entry-argument rule; `docs/jaiph-skill.md`, where the "parameter default value" mistake bullet now reads "use `name: T?` and `??`" (run `npm run build` afterwards); and a dated note in the design doc. CHANGELOG under Unreleased, marked **Breaking**.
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
