# typed-records — design doc

*Named, strictly typed record types (`type Review = { … }`) that are checked at compile time everywhere inside a Jaiph program, and checked at runtime only where untrusted text enters it: agent output (`prompt … returns T`) and any other text (`expr as T`).*

**Status:** proposed. Implementation is queued as tasks 1–8 below.
**Date (UTC):** 2026-12-05

## Problem

Jaiph already has half of a record system:

- `const r = prompt "…" returns "{ status: \"approve\" | \"reject\" }"` validates the agent's JSON, and the compiler checks `r.status` against the schema.
- `module` is a builtin record with compile-checked fields.

The half that is missing makes structured data unsafe as soon as it moves:

1. **Types die at the def boundary.** A def cannot declare that it returns a `Review`, so `const r = review(diff)` is a plain string and `r.status` is `E_VALIDATE` in the caller.
2. **Schemas are not reusable.** Every schema is a string literal at one prompt site, with escaped quotes for enum literals.
3. **Script output is never checked.** Scripts that print JSON are consumed with `jq` glue or string matching. Nothing fails when the shape drifts.
4. **Shapes are shallow.** One level of array-of-records, no nested records, no optional fields, and `r.a.b` does not parse.

## Model

There are two zones, with a hard border between them:

- **Inside a program, types are static.** Field access, passing a record to a def, returning it, and comparing an enum field to a literal are all checked by the compiler. A program that compiles cannot read a field that does not exist or compare an enum field to a value outside its literals.
- **At the border, text is converted explicitly and the conversion can fail.** Agent output, script stdout, CLI arguments, and any other string become a record only through one of two forms, and both are ordinary failing steps that `catch` and `recover` handle:
  - `prompt … returns T` tells the agent the shape (the schema instruction is appended to the prompt, as today) and checks the reply.
  - `expr as T` only checks.

A string never becomes a record implicitly. A record becomes a string implicitly wherever a string is expected (see [Leaving the program](#leaving-the-program)), because that direction cannot fail.

This is the TypeScript-types-plus-zod split, or Rust structs plus `serde::from_str`.

```jh
type Change = { path: string, note?: string }
type Review = {
  status: "approve" | "reject" | "unsure",
  changes: [Change],
}

def review(diff): Review {
  const r = prompt "Review this diff: ${diff}" returns Review   # border: checked at runtime
  return r                                                      # checked at compile time
}

def from_ci(): Review {
  const raw = fetch_ci_report()
  return raw as Review          # border: explicit, can fail
  # return raw                  # E_VALIDATE: def "from_ci" returns Review, got string; convert with "as Review"
}

def apply(r: Review) {
  if r.status == "approve" {    # field and literal both checked at compile time
    log "approved: ${r.changes}"  # array field widens to canonical JSON
  }
}

export def main(diff) {
  const r = review(diff)
  apply(r)
}
```

## Type declarations

```ebnf
type_decl  = [ "export" ] "type" TYPE_NAME "=" type_expr ;
type_expr  = scalar | enum | record | array | type_ref ;
scalar     = "string" | "number" | "boolean" ;
enum       = STRING { "|" STRING } ;
record     = "{" [ field { sep field } [ sep ] ] "}" ;
field      = IDENT [ "?" ] ":" type_expr ;
sep        = "," | NEWLINE ;
array      = "[" type_expr "]" ;
type_ref   = TYPE_NAME | IDENT "." TYPE_NAME ;      (* local, or imported through an alias *)
TYPE_NAME  = UPPER { ALNUM | "_" } ;
```

Rules:

| Aspect | Rule |
|---|---|
| Placement | Top level only. A `type` inside a def body is `E_PARSE`. |
| `type` keyword | **Contextual**, not reserved. It starts a declaration only at top level and only when followed by `TYPE_NAME =`. `type` stays usable as a param or `const` name, because existing programs use it. |
| Names | `TYPE_NAME` must start with an uppercase letter (`E_PARSE` otherwise, message says to capitalise). Type names join the unified per-module namespace, so `type Review` and `def Review` clash (`E_PARSE`). |
| Multi-line | A record may span lines. Fields are separated by `,` or a newline, and a trailing separator is allowed. |
| Nesting | Unlimited: records in records, arrays of arrays, arrays of scalars or enums. |
| Optional fields | `name?: T`. The key may be absent or `null` in input JSON. Both mean absent. |
| Recursion | A type that refers to itself, directly or through other types, is `E_VALIDATE` (`recursive type "X": X -> Y -> X`). |
| Unknown reference | `E_VALIDATE`, listing the types in scope. |
| Export / import | `export type` makes a type reachable as `alias.Name` from importing modules. Same rule as `export def`: across `import`, only exported names are reachable. |
| Equality | Structural. Two types are the same if their shapes are identical: same field names, same optionality, same field types, same enum literal **set**. There is no width subtyping and no enum widening at first. The legacy string schema `returns "{ … }"` is an anonymous type that follows the same rule, so it interoperates with named types. |

The string-schema form `returns "{ … }"` keeps working and accepts the full grammar above, apart from type references. It is not deprecated in this work.

## Where types are written

| Site | Syntax | Check |
|---|---|---|
| Prompt result | `const r = prompt … returns T` (inline and named prompts) | runtime, at the border |
| Conversion | `const r = expr as T`, `return expr as T` | runtime, at the border |
| Def result | `def name(params): T { … }` | compile time |
| Def parameter | `def name(r: T, other) { … }` | compile time at call sites. Runtime only for an entry def called from the CLI, `serve`, or MCP |
| Channel payload | `channel name: T -> route, …` | compile time at `send`. The route target's first param must accept `T` |

`T` is any `type_expr`, so `def tags(): [string]` and `as { ok: boolean }` are legal. Named types are the recommended style.

### `as T`

- Allowed as the outermost form of a `const` right-hand side and of a `return` value. Not inside interpolation, call arguments, or `if` subjects, which keeps every point that can fail at statement level, where `catch` and `recover` attach.
- The operand must be string-typed: a call to an untyped def or a script, an inline script, an identifier bound to a string, or a string literal. `as` on an expression that is already a record is `E_VALIDATE` (`already Review; "as" converts text`).
- `prompt … as T` is `E_PARSE`. The hint says to use `returns T`, which also tells the agent the shape.
- Runtime: the operand's text, trimmed, must be **exactly one JSON value**. There is no fenced-block or prose extraction. That lenient extraction stays specific to `prompt … returns`, because agents wrap JSON in prose and scripts should not. A failure fails the step with `as Review: <path> expected number, got string` (same path format as prompt schema errors), and it is not retried.
- `expr as T catch (e) { … }` and `recover` work, because `as` is part of the step.

### `def name(params): T`

- `:` sits between `)` and `{`. Today that slot is empty in `def_decl`.
- Every `return` in the def, including returns inside `catch` / `recover` bodies that return from the def, must be statically `T`. A string-typed `return` is `E_VALIDATE`, and the hint names `as T`.
- **Definite return.** A step list definitely returns when it contains a top-level `return` or `fail`, or an `if` with an `else` where every branch definitely returns. A typed def whose body does not definitely return is `E_VALIDATE` (`def "x" declares : Review but can finish without returning one`).
- A call to a typed def yields a record of type `T`. `async typed()` yields `Handle<T>`, and resolving it yields the record.
- An untyped def is unchanged: its result is a string / output handle, exactly as today.

### Typed parameters

- `def apply(r: Review, note)`. An unannotated parameter is `string`, as today.
- At a call site the argument must statically match. A string argument for a record parameter is `E_VALIDATE`, and the hint suggests converting first with `const r = x as Review`. A record argument for a string parameter is allowed (implicit widening).
- Entry defs (`jaiph run`, `serve`, `jaiph mcp`) get text arguments. For a typed parameter the runtime parses the argument with `as` semantics before the first step runs. A failure exits non-zero, names the parameter, and runs no step.

## The record value type

`record` becomes the fourth value type, next to `string`, `script`, and output handle. Arrays are record-family values too (`[T]`).

| Operation | Rule |
|---|---|
| Field access | `r.a.b.c`, any depth, every segment checked statically. Allowed wherever `IDENT.IDENT` is allowed today: `${…}`, bare in `return` / call args / `if` / `match` subjects. |
| Reading a scalar or enum field | Its text (`number` uses JSON number text, `boolean` is `true` / `false`). |
| Reading a record or array field | A record value of that type. In a string context it widens to canonical JSON. |
| Reading an absent optional field | `""` in a string context, and it compares as `""`. There is no null value. |
| Optional record or array fields | Usable only in string contexts in the first version (`${r.opt}` widens to canonical JSON or `""`). Reaching through one (`r.opt.x`), binding it (`const o = r.opt`), or passing it to a typed parameter is `E_VALIDATE` (`"opt" is optional; read it as text or make it required`). Narrowing is a follow-up. |
| `if` / `match` on an enum field | The literal on the right of `==` / `!=`, and every `match` arm string, must be one of the enum literals (`E_VALIDATE`, listing them). Regex arms are unchecked. |
| `if` / `match` on a whole record or array | `E_VALIDATE`. Compare a field. |
| `const r2 = r` | `r2` keeps type `T`. Today a bare-identifier const desugars to `"${r}"` (a string). For record-typed sources it must not. |
| Interpolation `${r}` | Canonical JSON (below). |
| Passing to a def | See [Typed parameters](#typed-parameters). |
| Returning from an untyped def | Widens to canonical JSON. The caller gets a string. |
| `for` | Unchanged in this work: `for x in r` on a record is `E_VALIDATE`. Iterating arrays is a follow-up. |

No record literals, no field assignment, no spread, no arithmetic. Records enter a program only through `returns` and `as`. Building records inside Jaiph would turn it into a general-purpose language, and nothing in the current use cases needs it.

### Leaving the program

A record widens to **canonical JSON** wherever a string is expected: `${r}`, a script argument, `stdin r -> script()`, `send r -> untyped_channel`, a string parameter, an untyped def's `return`, artifacts, and `run_summary.jsonl` values.

Canonical JSON means: compact (no whitespace), keys in the order the type declares them, absent optional fields omitted, unknown input keys dropped. Two runs that read the same data print the same bytes, which keeps logs, diffs, and test assertions stable.

**Unknown keys** in input JSON are accepted and dropped, as `validateSchema` does today. A record value contains exactly its declared fields.

**Numbers** are JSON numbers. There is no separate integer type. An integer field is a follow-up if real programs need it.

## Runtime representation

The runtime holds the parsed, validated value. It does not keep JSON text and re-parse it on every field read, which is what `resolveSubjectValue` in `src/runtime/kernel/node-workflow-runtime.ts` does today.

- `Scope` gains a `records: Map<string, RecordValue>` next to `vars` and `handles`. A name is bound in exactly one of them.
- `StepResult` gains `returnRecord?: RecordValue` next to `returnValue`. A typed def sets it, and the caller binds it.
- `Handle<T>` resolution carries the record through unchanged.
- The legacy per-field exports (`${capture}_${field}` in `vars`) set by typed prompt captures are kept for compatibility. They are derived from the record at bind time.
- An entry def's typed return is written to the return file as canonical JSON.

The compiler stores a static type per binding in the validator's scope (`src/transpile/validate-def-scope.ts`). That map replaces the current "typed prompt captures" bookkeeping in `src/transpile/validate-step-ctx.ts`.

## One type grammar, one validator

`src/prompt-schema.ts` becomes the single type grammar and parser (layer-0 leaf, no I/O), used by `type` declarations, `returns "…"` strings, and annotations. `src/runtime/kernel/schema.ts` becomes the single runtime checker. It produces either a `RecordValue` in canonical form or one error message with a JSON path. `describeSchema` describes nested types for the agent.

## Formatter

`jaiph format` lays out the new syntax and never adds, removes, or infers annotations. A formatter must not change what a program means, and adding `: Review` changes what later edits are allowed to do. Layout rules:

- One `type` per declaration, emitted in source order with the other declarations.
- A record type that fits on one line within the existing width rule stays on one line. A longer one is emitted one field per line with trailing commas.
- `def f(a: T, b): R {`, `channel c: T -> r`, `as T` and `returns T` are emitted with single spaces as shown.

## Tests and mocks

- A `mock prompt` response consumed by a prompt with `returns T` is validated against `T` at mock-consumption time, with the same error as a live reply. A mock cannot drift from the real shape.
- A mocked def or script whose real target declares `: T`, or whose result is consumed by `as T`, goes through the same check.

## Rejected alternatives

- **Implicit runtime check at a typed `return`** (no `as`). Rejected because it hides where a program can fail. With `as`, every fallible point is visible in the source, and the rest of the program is checked at compile time.
- **Unifying `returns` into `as`** (`prompt … as T`). Rejected because `returns` does more than check: it appends the schema instruction to the prompt. Two keywords for two behaviours.
- **Records kept as JSON text with a compile-time tag.** Rejected as the runtime model. It re-parses on every read and blurs the border, because any string could be passed off as a record by the runtime.
- **Nominal typing.** Rejected for now. Structural equality lets legacy string schemas, named types, and imported types interoperate without conversion. Revisit if two unrelated types with the same shape cause real confusion.
- **Formatter-inferred annotations.** Rejected. See [Formatter](#formatter).

## Implementation plan

Each step is a standalone queue task with its own acceptance criteria. Every step keeps the suite green and ships usable behaviour.

1. Shared type grammar and runtime checker (nested records, `[T]`, `?`, canonical JSON). Legacy string schemas gain nesting.
2. `type` declarations, `export type`, `returns T` / named-prompt `returns T`, formatter support.
3. Record value type: static type map in the validator, `r.a.b` access, enum-literal checks in `if` / `match`, `const r2 = r`, runtime `records` map.
4. `expr as T`.
5. `def name(params): T`, definite-return check, typed handles.
6. Typed parameters, including runtime parsing for entry defs (CLI, `serve`, MCP).
7. Mock validation against declared types.
8. Typed channels.
9. Docs: explanation page, language / grammar reference updates, skill file.

## Follow-ups (not queued)

- `for item in r.list` over array values.
- MCP `inputSchema` and `serve` request validation generated from typed entry-def parameters, plus structured MCP output from typed entry-def returns.
- Optional record fields as typed bindings (needs a narrowing rule).
- Enum widening (`"a"` is assignable to `"a" | "b"`) if structural exactness proves too strict.
