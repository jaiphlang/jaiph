# typed-records — design doc

*Named, strictly typed record types (`type Review = { … }`). They are checked at compile time everywhere inside a Jaiph program. Records are written in the program as literals (`const r = { … }`) or produced by a declaration that says what it returns (`prompt … returns T`, `script … returns T`). A string is always a string: there is no conversion from text to a record.*

**Status:** shipped (2026-12-06, commits `c2ae8877`…`65ffa8f0` plus the docs commit). See [Implementation notes](#implementation-notes) for gaps found in review.
**Date (UTC):** 2026-12-05

## Problem

Jaiph already has half of a record system:

- `const r = prompt "…" returns "{ status: \"approve\" | \"reject\" }"` validates the agent's JSON, and the compiler checks `r.status` against the schema.
- `module` is a builtin record with compile-checked fields.

The half that is missing makes structured data unsafe as soon as it moves:

1. **Types die at the def boundary.** A def cannot declare that it returns a `Review`, so `const r = review(diff)` is a plain string and `r.status` is `E_VALIDATE` in the caller.
2. **Schemas are not reusable.** Every schema is a string literal at one prompt site, with escaped quotes for enum literals.
3. **Script output is never checked.** Scripts that print JSON are consumed with `jq` glue or string matching. Nothing fails when the shape drifts.
4. **Records cannot be built in a program.** Passing structured data to a def or a channel means hand-writing JSON inside a string.
5. **Shapes are shallow.** One level of array-of-records, no nested records, no optional fields, and `r.a.b` does not parse.

## Model

- **A string is a string.** No operator, rule, or runtime step turns a string value into a record. `"{\"a\": 1}"` stays text.
- **Records come from three places only:**
  1. **Literals** in the program: `const r = { status: "approve", changes: [] }`. The shape is checked at compile time, and no text is converted at runtime. A field may hold a call or a prompt, and its value then has that call's type.
  2. **Declarations that say what they return**, for work done outside the program: `prompt … returns T` and `script … returns T`. The output is checked when the prompt or script finishes, and a mismatch fails that step like any other failure, so `catch` and `recover` handle it. `returns` sits on the declaration, so every call site gets the type.
  3. **Typed parameters of the entry def**, filled from outside by `jaiph run`, `serve`, or MCP. The argument is parsed before the first step runs.
- **Everything else is static.** Field access, passing a record to a def, returning it, sending it on a channel, and comparing an enum field to a literal are all checked by the compiler.
- **Leaving the program is implicit.** A record widens to canonical JSON wherever a string is expected, because that direction cannot fail.

```jh
type Change = { path: string, note: string? }
type Review = {
  status: "approve" | "reject" | "unsure",
  changes: [Change],
}

prompt review_diff(diff) = "Review this diff: ${diff}" returns Review

script ci_report = '''
  curl -s "$CI_URL/report.json"
'''
returns Review

def review(diff): Review {
  const r = prompt review_diff(diff) # checked when the prompt finishes
  return r                           # checked at compile time
}

def skipped(path): Review {
  # literal, checked at compile time
  return { status: "unsure", changes: [{ path: path, note: "not reviewed" }] }
}

def apply(r: Review) {
  if r.status == "approve" {         # field and literal both checked at compile time
    log "approved: ${r.changes}"     # array field widens to canonical JSON
  }
}

export def main(diff) {
  const r = review(diff)
  apply(r)
  const ci = ci_report()
  apply(ci)
}
```

## Type declarations

```ebnf
type_decl  = [ "export" ] "type" TYPE_NAME "=" type_expr ;
type_expr  = scalar | enum | record | array | type_ref ;
scalar     = "string" | "number" | "boolean" ;
enum       = STRING { "|" STRING } ;
record     = "{" [ field { sep field } [ sep ] ] "}" ;
field      = IDENT ":" type_expr [ "?" ] ;   (* optional is a T? type suffix; see 2026-12-06 note *)
sep        = "," | NEWLINE ;
array      = "[" type_expr "]" ;
type_ref   = TYPE_NAME | IDENT "." TYPE_NAME ;      (* local, or imported through an alias *)
TYPE_NAME  = UPPER { ALNUM | "_" } ;
```

| Aspect | Rule |
|---|---|
| Placement | Top level only. A `type` inside a def body is `E_PARSE`. |
| `type` keyword | **Contextual**, not reserved. It starts a declaration only at top level and only when followed by `TYPE_NAME =`. `type` stays usable as a param or `const` name, because existing programs use it. |
| Names | `TYPE_NAME` must start with an uppercase letter (`E_PARSE` otherwise, message says to capitalise). Type names join the unified per-module namespace, so `type Review` and `def Review` clash (`E_PARSE`). |
| Multi-line | A record may span lines. Fields are separated by `,` or a newline, and a trailing separator is allowed. |
| Nesting | Unlimited: records in records, arrays of arrays, arrays of scalars or enums. |
| Optional fields | `name: T?` (the `?` is a suffix on the whole field type — see the [2026-12-06 note](#note-2026-12-06-optional-is-a-type-suffix)). In JSON input the key may be absent or `null`; both mean absent. In a literal the field may be left out. |
| Recursion | A type that refers to itself, directly or through other types, is `E_VALIDATE` (`recursive type "X": X -> Y -> X`). |
| Unknown reference | `E_VALIDATE`, listing the types in scope. |
| Export / import | `export type` makes a type reachable as `alias.Name` from importing modules. Same rule as `export def`. |

The string-schema form `returns "{ … }"` keeps working and accepts the full grammar above, apart from type references. It is not deprecated in this work.

## Assignability

Types are structural. A value of type `S` may be used where `T` is expected when `S` is assignable to `T`:

| `S` | assignable to `T` when |
|---|---|
| scalar | `T` is the same scalar. |
| string literal `"x"` (from a literal in source) | `T` is `string`, or an enum that contains `"x"`. |
| enum | `T` is `string`, or an enum that contains every literal of `S`. |
| record | `T` is a record; every required field of `T` is present in `S`; `S` has no field that `T` lacks; each present field is assignable. |
| array `[E]` | `T` is `[F]` and `E` is assignable to `F`. The empty array literal `[]` is assignable to every array type. |

The check is implemented once in the compiler and used by every typed position. The legacy string schema is an anonymous type under the same rule, so it works with named types.

## Where types are written

| Site | Syntax | Check |
|---|---|---|
| Prompt result | `prompt … returns T` (inline and named prompts) | when the prompt finishes |
| Script result | `script name = … returns T`, `import script "…" as name returns T` | when the script finishes |
| Annotated const | `const r: Review = …` | compile time |
| Def result | `def name(params): T { … }` | compile time |
| Def parameter | `def name(r: T, other) { … }` | compile time at call sites. At runtime only for the entry def |
| Channel payload | `channel name: T -> route, …` | compile time at `send` |

`T` is any `type_expr`, so `def tags(): [string]` and `returns "{ ok: boolean }"` are legal (a `returns` schema is a quoted string or a named type, not an unquoted inline type). Named types are the recommended style.

### Record literals

```jh
const r = {
  status: "approve",
  changes: [{ path: "src/a.ts" }, { path: file, note: "${reason}" }],
}
const t: Review = { status: verdict.status, changes: [] }

const responses = {
  agent1: call_prompt(),
  agent2: prompt "hello" returns "{ hello: string }",
  report: ci_report(),
}
```

| Aspect | Rule |
|---|---|
| Positions | A `const` right-hand side and a `return` value accept any literal. A call argument, a `send` payload, and a nested literal inside those accept only **data literals** (no calls or prompts inside), because Jaiph does not nest captures inside calls. Not in `${…}`, `if`, or `match` subjects. |
| Data field values | A string literal (`${…}` interpolation allowed), a number literal, `true` / `false`, a bare identifier, a dotted field reference (`r.a.b`), a nested record literal, or an array literal `[ v, … ]`. |
| Producing field values | In a `const` / `return` literal, a field may also be anything a `const` right-hand side accepts: a def or script call, an inline script, an inline or named prompt (with or without `returns`), or a `match` expression. `async` is not allowed in a field. A `prompt … returns T` in a field counts as captured, so the "must capture to a variable" rule is satisfied. |
| Field types | A producing field has the type of what it produces: a record for a typed def, `script … returns T`, or `prompt … returns T`, and `string` otherwise. Output handles are read in full: a field is a force site, and a record never holds a handle. |
| Array literals | `[ v, … ]` follows the same rules as a record: anywhere a record literal is allowed, and elements may be producing values in a `const` / `return` literal (`const reviews = [review(a), review(b)]`). Without an expected type, the element type is the common type of the elements: string literals combine into the set of their literals (`["a", "b"]` is `["a" \| "b"]`, assignable to `[string]`), and records must have the same fields. Elements with no common type (`["a", 1]`) are `E_VALIDATE`; there are no union types. `[]` without an expected type is `E_VALIDATE` (`annotate it: const xs: [string] = []`). |
| Evaluation | Fields are evaluated one at a time, in source order, nested literals depth-first. If a field fails, the remaining fields do not run and the step fails with the failing field's error, prefixed with its path (`responses.agent2: prompt returned invalid JSON`). |
| `catch` / `recover` | Not allowed on a literal step in the first version (`E_PARSE`: bind the call to its own `const` to handle its failure). Re-running every field on `recover` would repeat side effects of the fields that already succeeded. |
| Type of a literal | With an expected type (annotated const, typed parameter, typed def return, typed channel), the literal is checked against it: every required field present, no extra fields, each value assignable. Without one, it gets its own anonymous type. Plain string literals stay string-literal types, so an unannotated `const r = { status: "approve" }` can still be passed where `status` is an enum. |
| Interpolated strings | `"${x}"` has type `string`, so it cannot fill an enum field. Use a bare field reference of that enum type instead (`status: r.status`). |
| Numbers | A number field accepts a number literal or a number-typed field reference. A string never fills a number field. |
| Multi-line | Fields separated by `,` or newlines, trailing separator allowed, same as type declarations. |
| Runtime | The runtime builds the value and stores it in canonical form. Data fields are not validated again: the compiler already proved their types. Producing fields bring values that were already checked where they were produced (typed prompt or script), or plain strings. |

There is still no field assignment, spread, or arithmetic. A literal is a value; to change a field, write a new literal.

### `prompt … returns T` and `script … returns T`

- A prompt's `returns` also appends the schema instruction to the prompt, as today. Agent replies keep their lenient JSON extraction (JSON inside prose or a fenced block).
- A script's `returns` is strict: when the script exits 0, its trimmed stdout must be exactly one JSON value matching `T`. A non-zero exit fails as today, without parsing.
- `returns` is allowed on named scripts, `import script`, and nested script declarations. An inline script cannot declare it (`E_PARSE`: name the script).
- A typed script's result is a record, not a byte stream, so it cannot be a `stdin` producer or a middle stage of a pipeline (`E_VALIDATE`). As the final stage it is allowed.
- Failures name the declaration and the JSON path: `script "ci_report" returns Review: changes[2].path expected string, got number`. They are not retried.

### `def name(params): T`

- `:` sits between `)` and `{`. Today that slot is empty in `def_decl`.
- Every `return` in the def, including returns inside `catch` / `recover` bodies that return from the def, must be assignable to `T`. A string-typed return is `E_VALIDATE`, and the hint says that text becomes a record only through `prompt` or `script` `returns`.
- **Definite return.** A step list definitely returns when it contains a top-level `return` or `fail`, or an `if` with an `else` where every branch definitely returns. A typed def whose body does not definitely return is `E_VALIDATE` (`def "x" declares : Review but can finish without returning one`).
- A call to a typed def yields a record of type `T`. `async typed()` yields `Handle<T>`, and resolving it yields the record.
- An untyped def is unchanged: its result is a string / output handle, exactly as today.

### Typed parameters

- `def apply(r: Review, note)`. An unannotated parameter is `string`, as today.
- At a call site the argument must be assignable. A string argument for a record parameter is `E_VALIDATE`. A record argument for a string parameter is allowed (widening).
- The entry def (`jaiph run`, `serve`, `jaiph mcp`) gets text from outside. For a typed parameter the runtime parses the argument with the strict script rule before the first step runs. A failure exits non-zero, names the parameter, and runs no step.

## The record value type

`record` becomes the fourth value type, next to `string`, `script`, and output handle. Arrays are record-family values too (`[T]`).

| Operation | Rule |
|---|---|
| Field access | `r.a.b.c`, any depth, every segment checked statically. Allowed wherever `IDENT.IDENT` is allowed today: `${…}`, bare in `return` / call args / `if` / `match` subjects, and as a literal field value. |
| Reading a scalar or enum field | Its text (`number` uses JSON number text, `boolean` is `true` / `false`). |
| Reading a record or array field | A record value of that type. In a string context it widens to canonical JSON. |
| Reading an optional field | The value has type `T?`. It flows as-is through a `const`, a `: T?` return, or an optional literal field; every other use reads it to a definite `T` with `?? <default>`. There is no implicit `""` and no null value (see the [2026-12-06 note](#note-2026-12-06-optional-values-flow)). |
| Optional values of any type | Flow through `const`, `: T?` returns, and optional literal fields, and turn definite with `?? <default>` everywhere else. Reaching through an optional segment keeps the whole path optional (map semantics): `r.user.name` is `string?` when `user` or `name` is optional, and is absent when any segment along the way is absent (see the [2026-12-06 note](#note-2026-12-06-optional-values-flow)). |
| `if` / `match` on an enum field | The literal on the right of `==` / `!=`, and every `match` arm string, must be one of the enum literals (`E_VALIDATE`, listing them). Regex arms are unchecked. |
| `if` / `match` on a whole record or array | `E_VALIDATE`. Compare a field. |
| `const r2 = r` | `r2` keeps type `T`. Today a bare-identifier const desugars to `"${r}"` (a string). For record-typed sources it must not. |
| Interpolation `${r}` | Canonical JSON (below). |
| Returning from an untyped def | Widens to canonical JSON. The caller gets a string. |
| `for` over an array | `for c in r.changes { … }` binds each element in order, with the element's static type: a record element is a record binding, and a scalar or enum element reads as its text. An empty array runs zero iterations. `for` iterates typed arrays only; `for` over a string, a record, or an optional array field is `E_VALIDATE` (see the 2026-12-06 note below). |
| Indexing and length | `xs[i]` reads an element as `T?` (needs `??`); `xs.length` is a definite `number`. Implemented 2026-12-07 — see [Follow-ups](#follow-ups-not-queued). `${r.list}` still reads the whole array as canonical JSON. |

### Leaving the program

A record widens to **canonical JSON** wherever a string is expected: `${r}`, a script argument, `stdin r -> script()`, `send r -> untyped_channel`, a string parameter, an untyped def's `return`, artifacts, and `run_summary.jsonl` values.

Canonical JSON means: compact (no whitespace), keys in the order the type declares them, absent optional fields omitted, unknown input keys dropped. Two runs that read the same data print the same bytes, which keeps logs, diffs, and test assertions stable.

**Unknown keys** in JSON from prompts, scripts, and entry arguments are accepted and dropped, as `validateSchema` does today. In a literal, an extra field is a compile error.

**Numbers** are JSON numbers. There is no separate integer type.

## Runtime representation

The runtime holds the parsed, validated value. It does not keep JSON text and re-parse it on every field read, which is what `resolveSubjectValue` in `src/runtime/kernel/node-workflow-runtime.ts` does today.

- `Scope` gains a `records: Map<string, RecordValue>` next to `vars` and `handles`. A name is bound in exactly one of them.
- `StepResult` gains `returnRecord?: RecordValue` next to `returnValue`. A typed def sets it, and the caller binds it.
- `Handle<T>` resolution carries the record through unchanged.
- The legacy per-field exports (`${capture}_${field}` in `vars`) set by typed prompt captures are kept for compatibility. They are derived from the record at bind time.
- An entry def's typed return is written to the return file as canonical JSON.

The compiler stores a static type per binding in the validator's scope (`src/transpile/validate-def-scope.ts`). That map replaces the current "typed prompt captures" bookkeeping in `src/transpile/validate-step-ctx.ts`.

## One type grammar, one checker

`src/prompt-schema.ts` becomes the single type grammar and parser (layer-0 leaf, no I/O), used by `type` declarations, `returns "…"` strings, and annotations. `src/runtime/kernel/schema.ts` becomes the single runtime checker for text from outside. It produces either a `RecordValue` in canonical form or one error message with a JSON path. `describeSchema` describes nested types for the agent. Compile-time assignability lives in one compiler module, used by every typed position.

## Formatter

`jaiph format` lays out the new syntax and never adds, removes, or infers annotations. A formatter must not change what a program means, and adding `: Review` changes what later edits are allowed to do. Layout rules:

- One `type` per declaration, emitted in source order with the other declarations.
- A record type or record literal that fits on one line within the existing width rule stays on one line. A longer one is emitted one field per line with trailing commas.
- `def f(a: T, b): R {`, `const r: T = …`, `channel c: T -> r`, and `returns T` are emitted with single spaces as shown. A multi-line script's `returns` goes on the line after the closing delimiter, as for named prompts.

## Tests and mocks

- A `mock prompt` response consumed by a prompt with `returns T` is validated against `T` when it is consumed, with the same error as a live reply. A mock cannot drift from the real shape.
- A mocked script whose declaration has `returns T`, and a mocked def whose declaration has `: T`, go through the same check.

## Rejected alternatives

- **An `as T` conversion operator.** Rejected: a string is a string. Text from outside the program becomes a record only where the outside work is declared (`prompt` / `script` `returns`) or where the program is entered (typed entry parameters). Records made inside the program are literals, checked at compile time. Every point that can fail at runtime is a prompt, a script, or the entry.
- **`returns` on calls instead of declarations.** Rejected: a declaration-level type gives every call site the type, and the declaration is the one place that knows what the outside work prints.
- **Implicit runtime check at a typed `return`.** Rejected because it hides where a program can fail.
- **Records kept as JSON text with a compile-time tag.** Rejected as the runtime model. It re-parses on every read and blurs the line between text and records.
- **Nominal typing.** Rejected for now. Structural assignability lets legacy string schemas, named types, imported types, and literals interoperate.
- **Formatter-inferred annotations.** Rejected. See [Formatter](#formatter).

## Implementation plan

Each step is a standalone queue task with its own acceptance criteria. Every step keeps the suite green and ships usable behaviour.

1. Shared type grammar and runtime checker (nested records, `[T]`, `?`, canonical JSON). Legacy string schemas gain nesting.
2. `type` declarations, `export type`, `returns T` on prompts, formatter support.
3. Record value type: static type map in the validator, `r.a.b` access, enum-literal checks in `if` / `match`, `const r2 = r`, runtime `records` map.
4. `script … returns T`.
5. Record literals, `const r: T = …`, and the shared assignability check.
6. `def name(params): T`, definite-return check, typed handles.
7. Typed parameters, including runtime parsing for the entry def (CLI, `serve`, MCP).
8. Mock validation against declared types.
9. Typed channels.
10. `for` over arrays.
11. Docs: explanation page, language / grammar reference updates, skill file.

## Follow-ups (not queued)

Everything else from the plan shipped. What is truly still open:

- ~~`async` fields in a record literal (`{ a: async f(), b: async g() }`) to fan out concurrently, joined when the literal is built.~~ **Implemented (2026-12-07).** A call field in a `const` / `return` literal may be made `async` at any nesting depth. Every `async` field starts in source order (plain fields stay sequential), the literal joins every field before it is built with no cancellation on failure, and a failure reports the first failing field in source order. Each `async` field is its own child step in the run tree, labelled with its field path. Type checking is unchanged (an `async` field's type is the callee's return type). `catch` / `recover` on the literal step stays disallowed; `async` on a non-call field is `E_PARSE`. The runtime builder (`src/runtime/kernel/build-literal.ts`) starts the branches and joins them; `src/parse/record-literal.ts` parses the field. See [Record literals](../docs/language.md#record-literals).
- ~~Array indexing (`r.list[0]`) and length.~~ **Implemented (2026-12-07).** `xs[i]` reads an array element with the static type `T?` (optional, needs `?? <default>`), exactly like an optional field; indexes chain (`m[0][1]`, `r.rows[0].cells[2]`) and chaining maps over absence (`r.items[0].name ?? ""`). The index is a non-negative integer literal or a `number`-typed name; an out-of-range, negative, or non-integer index is absent at runtime, never a failure. `xs.length` has the definite type `number`; `.length` is array-only (on a record it is ordinary field access, on a string it is `E_VALIDATE`), and maps over an optional array (`r.tags.length` is `number?`). Indexing a non-array and a non-number index are `E_VALIDATE`. Both work everywhere a field path works (interpolation, `if` / `match` subjects, call arguments, record-literal fields, `return`, `send`). One shared path grammar + tokenizer (`src/field-path.ts`) is used by the parser, the compiler (`walkFieldPath` in `src/transpile/validate-field-path.ts`), the runtime (`src/runtime/kernel/record-path.ts`), and the config interpolator. See [Dot notation](../docs/language.md#prompt-agent-interaction).
- ~~List comprehensions `[expr for x in xs if cond]` with per-element `async`.~~ **Implemented (2026-12-07).** The value-producing form of `for`: it maps an array to `[T]` (`T` = the element's static type), with an optional `if` filter reusing the `if`-condition grammar and the loop variable scoped to the comprehension. The source obeys the same array rule as a block `for` (optional source needs `?? []`); a bare `T?` element (optional field / index) needs `??`. A comprehension is allowed wherever an array literal is (`const`, `return`, call arguments, record-literal fields, `send`); in a call-argument / `send` payload the element is data-only, as for any literal there, while a `const` / `return` / record-literal element may be a call, a prompt, or `async` plus a call / prompt. Sequential elements run in input order (one child step `[i]` each; a filtered-out element runs no step); `async` elements reuse the record-literal fan-out join (start in input order, join all with no cancellation, results in input order, first failure by index). The new `run.max_async` config (positive integer, default 8) caps concurrent `async` branches for both comprehensions and async literal fields (not `async` statements); the shared scheduler lives in the interpreter. The parser (`src/parse/comprehension.ts`, reusing the shared `if`-condition primitives in `src/parse/if-condition.ts`), validator (`src/transpile/validate-comprehension.ts`), and runtime (`buildComprehension` in `src/runtime/kernel/node-workflow-runtime.ts`, reusing `buildFieldValue`) each own their piece. Also fixed two index diagnostics: an untyped-const index now hints `declare it const i: number = 1`, and a string index inside `??` (`r.xs["a"] ?? ""`) reports the real index problem. See [Comprehensions](../docs/language.md#comprehensions) and [`run.max_async`](../docs/configuration.md#concurrency-cap-for-async-branches).
- ~~A postfix `fold` to carry state across an array (the one loop where each round needs the previous round's result).~~ **Implemented (2026-12-08, 0.17.0).** `SOURCE fold (acc: T = init, x) { body }`, shaped like `recover`: a required typed accumulator with a starting value, then a def-like body whose `return` yields the next accumulator (not the enclosing def's return). Valid only as a `const` / `return` value. The source obeys the same array rule as a block `for` / comprehension (optional source needs `?? []`); `T` must be definite (`T?` is `E_VALIDATE`) and `INIT` (the `??`-default grammar) must be assignable to `T`. `acc` / `x` are fresh immutable bindings per round, invisible after the fold. Every path must `return` and each return must be assignable to `T` (like a typed def); `async` anywhere in the body is `E_VALIDATE`. Rounds run strictly sequentially, each a child step `[i]`; a failing round fails the fold (later rounds skipped). `catch` / `recover` on the fold itself is `E_PARSE` (handle failure on the steps inside); folds nest, and an inner body can read the outer `acc` / `x`. No early exit (`break acc`) and no postfix `map` / `filter` (comprehensions cover those). The parser (`src/parse/fold.ts`), validator (`src/transpile/validate-fold.ts` plus the body scoping / descent in `src/transpile/validate-def-scope.ts`), and runtime (`buildFold` in `src/runtime/kernel/node-workflow-runtime.ts`, reusing `resolveCoalesceDefault` with `resolveCoalesce`) each own their piece. See [fold](../docs/language.md#fold).

## Implementation notes

Review on 2026-12-06 against an end-to-end program and the error cases above found that everything in this document works as written. The review also caught these diagnostics that pointed the wrong way, and all of them have since been fixed, so the current behaviour matches this document:

- `${r.list[0]}` inside a string used to compile and print the text `${r.list[0]}` unchanged instead of failing with `E_PARSE` (`indexing is not supported; iterate with for`). The bare form `const v = r.list[0]` was rejected, but with the generic "invalid const value" message.
- When a typed script's output did not match its type, the `catch` / `recover` binding held only the script's raw output. The message that said what was wrong reached the console but not the binding.
- `async` inside a record literal field failed with a misleading parse error (`expected ':' after field …`) instead of saying `async` is not allowed there.
- A bad typed entry argument printed the right message, then also "Run failed (exit 1) with no error output", which contradicted it.
- The unknown-field message still said "not defined in the returns schema" for script captures and literals, not only for prompts.

Two rules that the examples first got wrong, both existing language rules rather than changes: a named prompt is called with `prompt name(args)`, and a call cannot be nested inside another call's arguments, so `apply(review(diff))` is written as two steps. `catch` attaches to a call statement, not to a `const` capture.

### 2026-12-06 — `for` iterates arrays only

Line iteration over strings is removed (breaking). `for x in <string>` was the last place the language silently turned text into structure; a string is always a string, so it goes. `for` keeps its syntax and iterates **typed arrays only** — an array field (`r.changes`), an array-typed binding or parameter, or a `for` iterator whose element is itself an array. A string source (untyped parameter, untyped call capture, `const` string, `${…}` string, module-level const, or an untyped `Handle<string>`) is `E_VALIDATE` (`for iterates arrays only; "<name>" is a string. Have the producing script or prompt declare returns { items: [string] } and iterate that`), reported at the source token. There is no compatibility mode, deprecation warning, or flag. The AST kind `for_lines` is renamed `for_each`; `src/runtime/string-lines.ts` is deleted. To loop over a list of lines, a script or prompt declares `returns { items: [string] }` and prints JSON, and the program iterates that array.


### 2026-12-06 — optional is a type suffix `T?` {#note-2026-12-06-optional-is-a-type-suffix}

**Breaking.** An optional record field is now spelled `name: T?` — a `?` suffix on the whole field type — instead of `name?: T`. There is one spelling in one place (the type), and it applies everywhere a record field appears: `type` declarations, inline types (typed params, typed channels, `const r: T`, def return / parameter types), and quoted `returns "{ … }"` strings. The suffix binds to the entire type, so `"pass" | "fail"?` is an optional enum and no parentheses are needed or accepted.

The grammar lives in one place, `src/prompt-schema.ts`, so the compiler and runtime share it. The AST is unchanged: `TypeField.optional` still carries optionality, now set from the suffix, and runtime behaviour (absent or `null` means absent, canonical JSON omits absent fields, `describeSchema` still says `(optional)`) is identical. The formatter emits `name: T?`; the old spelling no longer parses. Errors, with line and column:

- `name?: T` → `E_PARSE optional is written on the type: name: T?`
- `[T?]` → `E_VALIDATE array elements cannot be optional`
- `T??` → `E_PARSE`
- a bare optional type such as `type X = T?` → `E_VALIDATE a type cannot be optional; write ? where the type is used`

Typed records are unreleased, so there is no compatibility form. Optional values flowing through the program, `??`, optional parameters, and optional returns build on this change in later work.


### 2026-12-06 — optional values flow; use them with `??` {#note-2026-12-06-optional-values-flow}

**Breaking.** `T?` is now a **static type** that flows through the program, not a string-only field read. This ships the "Optional record fields as typed bindings" [follow-up](#follow-ups-not-queued) above — without a narrowing rule: the default is supplied at the use site with `??`, not inferred from a flow analysis.

- **`T?` is a type.** An optional value can be stored in a `const` or returned from a `def … : T?` as-is. Optionality propagates through field paths with **map semantics**: `r.user.name` is `string?` when `user` **or** `name` is optional, and is absent when any segment along the way is absent. There is no `.?` operator, no null, no narrowing, no `exists`, and no implicit `""`.
- **Every other use needs `??`.** A bare optional is `E_VALIDATE` (`"<path>" is optional; write <path> ?? <default>`) in `${…}`, an `if` / `match` subject, a `for` source, a call argument, `send`, a `return` in a def **without** `?`, `stdin`, and a required record-literal field.
- **`<optional expr> ?? <default>` has the definite type `T`** — the source's declared type, not the default's. `r.verdict ?? "pass"` keeps the enum type; `r.meta ?? { … }` is a record. A `??` whose left side is already definite is `E_VALIDATE` at the `??` column (`"<path>" is never missing; remove ?? and its default`).
- **Defaults** are a literal (`""`, `"pass"`, a number, `true` / `false`, `[]`, `[ … ]`, `{ … }`) or a bare name of a definite binding. A call, prompt, inline script, nested `??`, or parenthesised form is `E_PARSE` (`?? default must be a literal or a name`). The default must be assignable to `T` (an enum default must be a member, `[]` fits any array, a record literal has exactly the declared fields); a mismatch uses the usual assignability message prefixed `default for "<path>": `.
- **Precedence.** `??` binds tighter than `==`, `!=`, `=~`, `!~`, so `if r.verdict ?? "pass" == "fail"` means `(r.verdict ?? "pass") == "fail"`.
- **Inside `${…}`** a string-literal default parses — `"hi ${r.name ?? "anon"}"`, `"${name ?? ""}"` — with `\$` escapes and a `}` inside the default string working. The valid `${…}` forms are `${name}`, `${name.field…}`, `${ref(args)}`, and now `${<optional expr> ?? <default>}` (single spaces around `??`).
- `def f(): T?` is allowed; a `return` in the body may give a `T?` or a `T`.
- The formatter emits `a ?? b` and `): T?` with single spaces and round-trips. `jaiph graph` shows the expression text unchanged.
- Canonical JSON (`${r}`) still omits absent / null fields and keeps present-empty ones (`{"f":""}`, `{"f":[]}`, `{"f":{}}`).

```jh
type User = { name: string? }
type R = { title: string, user: User?, verdict: "pass" | "fail"?, tags: [string]?, meta: { owner: string }? }

def pick_name(r: R): string? {
  return r.user.name                 # optional chain → string?; allowed because the return type is optional
}

export def main() {
  const r = load()
  const name = r.user.name           # const carries string?
  log "hello ${name ?? "Josh"}"
  const n = pick_name(r)             # string?
  if r.verdict ?? "pass" == "fail" {
    log "failed"
  }
  for t in r.tags ?? [] {
    log "tag ${t}"
  }
  # m has the definite type { owner: string }
  const m = r.meta ?? { owner: "nobody" }
  # an optional field of a literal is passed as is (absent omits the key)
  const copy = { title: r.title, user: r.user }
  log "${copy}"
  log "${r}"                         # whole record: absent fields omitted, no ?? needed
}
```

### 2026-12-06 — optional parameters `name: T?` and strict entry arguments {#note-2026-12-06-optional-parameters}

**Breaking.** A `def` (and named-prompt) parameter is optional when its type ends in `?` (`name: string?`, `r: Review?`, `tags: [string]?`); the stored type is the definite `T`. This builds directly on the [optional-values note](#note-2026-12-06-optional-values-flow) above — an optional parameter is just a `T?` source seeded into the def's scope — and tightens entry-argument binding.

- **Declaration.** Optionality is written on the type. `name?` and `name?: T` are `E_PARSE` (`optional is written on the type: name: string?`). Optional parameters must come after every required one (`E_PARSE` — `optional parameters must come after required ones`). There is no untyped optional form. (A declaration-site default `name: T = x` was later added — see the [parameter-defaults note](#note-2026-12-08-parameter-defaults).)
- **In the body.** An optional parameter is a `T?` source: every rule from the optional-values note applies, so a bare use needs `?? <default>`.
- **At call sites.** An optional parameter is an optional slot that accepts a `T?` or a `T` argument as-is; a required or untyped parameter still needs `??` on an optional argument. Trailing optional arguments may be omitted; fewer than the required count is the usual arity `E_VALIDATE`. Scripts have no typed parameters, so a script argument is always a definite value.
- **Entry defs** (`jaiph run`, `jaiph mcp` `tools/call`, `jaiph serve` REST). A missing required argument fails before any step runs with `missing argument "<name>"`, on the same path and exit behaviour as a typed-argument error. A missing optional one is absent; an explicit `""` is a present empty string for `string?` and a parse error for a record or array type (the strict JSON rule).
- **Runtime.** Absence passes through a def-call argument with the same representation as an optional value, never as `""`.
- **Formatter.** Emits `name: T?` and round-trips.
- **Migration.** `examples/say_hello.jh` made `name_arg` optional (`main(name_arg: string?)`, `valid_name(name_arg ?? "")`). The `.jaiph/*.jh` entry defs are migrated by the maintainer; a caller may omit any parameter marked `T?` there.

### 2026-12-08 — parameter defaults `name: T = default` {#note-2026-12-08-parameter-defaults}

A `def` (and named-prompt) parameter may carry a default with `name: T = default`, agreed 2026-12-08 for 0.17.0 to match `fold (acc: T = init, x)`. It builds on the [optional-parameters note](#note-2026-12-06-optional-parameters): a defaulted parameter is an optional call slot, but inside the body it is the **definite** `T` (no `??`), because the default fills any absence at the binding site.

- **Declaration.** The type is required — an untyped `name = "x"` is `E_PARSE` (`a parameter default needs a type: write name: string = "x"`) — and must be definite — `name: T? = "x"` is `E_PARSE` (`a parameter is either optional (T?) or has a default, not both`). The default is read by the **one shared reader** that reads a `??` default and a `fold` starting value (`parseCoalesceDefault`): a string / number / boolean literal, a record / array literal, or the name of a module-level `const`. It must be assignable to `T` (`E_VALIDATE`, through the same `checkLiteralAgainst` path as a fold starting value); a non-const name is `E_VALIDATE`. Defaulted and `T?` parameters share the one trailing group after the required ones. A named prompt is otherwise text, so a bare typed prompt parameter stays `E_PARSE`; a defaulted one is the single exception (it needs a type to check its default).
- **In the body.** The parameter is the definite `T` — a bare use needs no `??`.
- **At call sites.** A defaulted parameter is an optional slot: a trailing argument may be omitted (the arity `E_VALIDATE` for too few counts only required parameters; too many is still an error), and a `T?` argument is accepted. An absent argument (omitted, or a `T?` source that resolved absent, even through several def calls) takes the default **at the def that binds it**, so absence never reaches the body.
- **Entry defs** (`jaiph run`, `jaiph mcp` `tools/call`, `jaiph serve` REST). An omitted argument takes the default; an explicit `""` is a present empty string for `string` (a parse error for a non-string type). In the MCP `inputSchema` and the serve OpenAPI request body a defaulted parameter is left out of `required` and carries its default as a JSON Schema `"default"`.
- **Runtime.** The default resolves through the same `resolveCoalesceDefault` the `??` and `fold` paths use, against the module consts in scope; `bindEntryArgs` treats a defaulted slot as optional and `executeDef` / `executeLocalDef` / the named-prompt binder apply the default when the slot is absent.
- **Formatter.** Emits `name: T = default` and round-trips (one `renderParams` shared by `def` and named-prompt headers).
- **Parser / validator / entry.** `src/parse/param-default.ts` (the shared `name: T = default` reader) feeds `src/parse/def-header.ts` and `src/parse/prompt-def.ts`; `src/parse/core.ts` (`parseParamList`) grew the default branch; `src/transpile/validate-param-default.ts` checks assignability; `lookupCalleeParams` / `validateNamedPromptCall` fold defaults into the optional-slot set; the MCP / serve schema (`schemaForParams`) and `validateToolArgs` / `positionalToolArgs` treat them as optional with a schema `"default"`. See [Typed parameters](../docs/language.md#typed-parameters).
