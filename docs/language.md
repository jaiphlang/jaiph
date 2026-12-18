---
title: Language
permalink: /reference/language
diataxis: reference
redirect_from:
  - /language
  - /language.md
---

# Language

Jaiph is a small language for orchestrating scripts and agent calls. The steps go in a `def`, which is a function whose body is a list of steps, and a def is called by its name, e.g. `greet(name)`. A def is not a value, so it can't be stored in a variable or passed as an argument. Each step either runs something (a script, another def, or an agent prompt), binds a value to a name, returns or logs a value, makes a decision with `if` or `match`, loops over the elements of an array with `for`, or sends a message on a channel.

You write a Jaiph program as one or more modules. Each `.jh` module holds top-level definitions: defs, scripts, channels, constants, imports, and an optional `config` block. The rest of this page describes what you can write inside those definitions.

A value in a def is a `string`, a `number` or `boolean`, a `script`, an **output handle**, or a **record**. A `string` is ordinary text that you can interpolate, pass as an argument, and return. A `number` or `boolean` is a JSON value, and it keeps that type when it is bound to a name or copied. A `script` is an executable body that you invoke with a bare call. An **output handle** is what a call returns: its bytes stay on disk (or in a pipe) until a **force site** slurps them into a string; `stdin` and an unused result do not slurp. A **record** is a typed, structured value, such as a typed-prompt capture or a [record literal](#record-literals) built in the program. You read it field by field, and it widens to canonical JSON wherever a string is expected. The Value types table below lists what you can do with each and which uses the validator rejects.

The def runtime (`src/runtime/kernel/node-workflow-runtime.ts`) executes these definitions. It dispatches on `StepDef.type` and evaluates every value through one private `evaluateExpr` over `Expr.kind` (seven expression kinds). See [Architecture](architecture.md#core-components).

For the formal grammar (EBNF, lexical rules, and the validation catalog) see [Grammar](grammar.md). For why the language is shaped the way it is, see [Why Jaiph](why-jaiph.md).

## Value types

| Type | What it is | Operations |
|---|---|---|
| `string` | Text. Literals, params, slurped handles. | `${…}` interpolation, call arguments, `const`, `prompt` body, `send` payload, `return`. |
| `script` | The declaration. | Invocable with a bare call `name(args)`. |
| output handle | The result of a script / def / prompt call, and of a `recover` / `catch` binding. Its bytes live on disk (or in a pipe) until a force site slurps them. | `stdin h -> script()` and a `prompt h` / `prompt ${h}` body stream it; a force site slurps it to a `string`. |
| `number` / `boolean` | A JSON number or `true` / `false`: a typed field, a typed parameter, a [typed def](#def-return-types) result, or an annotated literal (`const n: number = 3`). Held as the JSON value, not as text: binding it to a name (`const n = r.n`, a `for` element, a `match` or `??` result) and copying it (`const m = n`, a [literal field](#record-literals)) keep the type. Text becomes a `number` / `boolean` only where it enters the program against a declared type: a typed script's stdout, a prompt answer (`returns T`), or a [typed entry argument](#typed-parameters). An unannotated `const n = 3` is the string `"3"`. | Numeric and boolean [conditions](#if-conditional-guard); prints as its canonical JSON text (`3`, `true`) wherever a `string` is expected, so a number literal prints the same however it is written or used: `const w: number = 2.50` and an inline default `${p ?? 1.50}` both print `1.5`. |
| `record` | A typed-prompt or [typed-script](#script) capture (`returns T`), a [record literal](#record-literals) (`const r = { … }`, annotated or not, in a def or at [module level](#module-level-const)), a `const r2 = r` copy, a [`match`](#match-pattern-match) whose arms are records, or a required record / array field of one. Held as the parsed, canonical value; reads never re-parse JSON. | Deep field access `r.a.b.c`, array indexing `xs[i]` (optional) and length `xs.length`, and enum-field comparison in `if` / `match` ([Dot notation](#prompt-agent-interaction)); widens to **canonical JSON** wherever a `string` is expected (`${r}`, a call argument, `send`, `return`). |

A call **always runs at the call site** — this is lazy *slurp*, not lazy execution. The result is an output handle, not a string; the bytes are read into memory only at a force site. A huge slurp may exhaust memory — that is you asking for the bytes.

**Force (slurp the handle → `string`):**

- `const x = <call>()`
- `if` / `match` subject, `${x}` interpolation, a call argument, `log` / `logerr` / `logwarn`
- an **interpolated** `prompt` body that embeds a handle inside a constructed string (`prompt "… ${x} …"` or `prompt """… ${x} …"""`) — building the string slurps the handle, and the agent is sent that built string, never a path
- `return <call>()` yields a handle to the caller; the caller slurps only at *its* force site. Printing the entry def's return streams the file to you rather than pulling it through memory.

**Keep as an output handle (no in-memory string):**

- A statement call whose result is unused (`` 'echo hi'() ``, `fetch_log()`)
- `stdin <handle> -> script()` and `stdin <call>() -> script()` — the bytes stream into the child from disk
- A `prompt x` / `prompt ${x}` body that is exactly a handle (the identifier or bare-ref form, not embedded in a larger string) — the handle's bytes stream into the agent transport instead of being slurped, the same keep-as-handle rule as `stdin`
- A `recover (failure)` / `catch (err)` binding — until a force site reads it

Crossings: interpolating, an `if` subject, or a call argument on a handle **is** the slurp — after it, the value is a `string`. A `string` cannot be invoked as a call (`E_VALIDATE: strings are not executable`). A `script` is not interpolatable, not `const`-assignable by name, and not a valid `prompt` body. Do not interpolate a handle as a filesystem path. Crossings produce specific `E_VALIDATE` messages identifying the violated rule.

## Module surface

| Top-level | Description |
|---|---|
| `import "path" as alias` | Loads another module. `.jh` is appended unless the path already ends in `.jh`. Resolution: relative-first; then, for paths containing a `/` (and when a workspace root is known), library fallback (`<workspace>/.jaiph/libs/<name>/...`). The resolved file must be inside the workspace or the entry file's directory; otherwise `E_IMPORT_NOT_FOUND`. |
| `import script "path" as name [use KEY … \| env { … }] [returns T]` | Loads an external script file (no `.jh` appended). Path is relative-only. Treated as a `script` symbol. The optional `use` or [`env`](#the-env-clause) clause sets the script's child environment, same as on a named `script`; an optional [`returns T`](#script) declares the record type its stdout parses into. |
| `export def` / `export script` | Marks a definition public. Names are private by default: same-file code can call any name; `import` can only call names listed in `mod.exports`. Zero exports means nothing is public. |
| `channel name [: T] [-> target [, target …]]` | Declares a named queue. Inline routes target defs with 1 to 3 parameters (message, channel, sender). An optional [`: T` payload type](#send-channel-message) checks `send` and the route targets at compile time. |
| `const NAME [: T] = value` | Module-scoped immutable binding: a double-quoted or triple-quoted string, a single bare token (an identifier or a number), or a data-only record / array literal. See [Module-level `const`](#module-level-const). |
| `config { … }` | Module-level configuration block (`agent.*`, `run.*`, and `module.*`). See [Configuration](configuration.md). |
| `script name [use KEY … \| env { … }] = … [returns T]` | Executable definition. Invoked with a bare call `name(args)`. The optional `use` clause requests host env keys for this script's subprocess; each key must be granted with `--env KEY[=VALUE]` (see [Subprocess environment](#subprocess-environment)). [`env { … }`](#the-env-clause) is the block spelling, which can also set a child variable from a grant or a const. An optional [`returns T`](#script) declares the record type its stdout parses into. |
| `prompt name([params]) [use KEY … \| env { … }] = …` | Named, parameterised [prompt](#named-prompts). Invoked with `prompt name(args)`, never a bare call `name(args)`. The optional `use` or [`env`](#the-env-clause) clause sets this prompt's agent environment (same `--env` grant as a script). |
| `def name([params]) [: T] { … }` | Interpreted callable. Invoked with a bare call `name(args)`. A parameter may declare a record [type](#typed-parameters) (`r: Review`); an optional [`: T` return type](#def-return-types) declares the record type the def returns. `export def main` is the `jaiph run` entry; it is optional in library modules. |

Visibility: same-file, all names. Across `import`, only names in `mod.exports` (`E_VALIDATE: "<name>" is not exported from module "<alias>"`). Zero exports means nothing is public.

The unified per-module namespace covers channels, defs, scripts, named prompts, script-import aliases, and top-level `const`. Duplicates are `E_PARSE`. `main` is reserved as the run entry: if a symbol named `main` exists, it must be `export def main`.

## The `module` record

`module` is a builtin record that lets any def read the `.jh` file it is running in. It is the same kind of value as a `prompt` capture with a `returns` schema, so the compiler knows its fields and reports a bad field name as `E_VALIDATE`. It is not JSON in the program, and it is not a declared struct. `module` is a [reserved name](grammar.md#lexical-rules), so no `def` parameter, `const`, `def`, `script`, `prompt`, `channel`, or import alias may be named `module`, whether at the top level or nested (`E_PARSE`).

| Field | Value |
|---|---|
| `module.file` | Absolute path of the `.jh` file that contains the def now running. |
| `module.dir` | Directory of that file. No trailing slash, so `"${module.dir}/sources.json"` joins correctly. |
| `module.name` | The `module.name` string from that file's module-level [`config`](configuration.md#module-keys), or `""` when unset. |
| `module.version` | Same, for `module.version`. |
| `module.description` | Same, for `module.description`. |

The value follows the file, not the process. `main` in `flow.jh` sees `flow.jh`. A def in an imported `lib.jh` sees `lib.jh`, even when `flow.jh` called it. A nested def sees the file it was written in. The fields read the same way wherever a value can appear: inside a `"${module.dir}"` string, in a `return`, in an `if` / `match` subject, and as a bare call argument such as `save(module.dir)`. A script never sees Jaiph names in its environment, so a def passes `module.dir` to a script as an argument.

```jaiph
export def main() {
  const manifest = "${module.dir}/sources.json"
  return module.file
}
```

## Type declarations

A `type` declaration names a reusable record (or any [type expression](grammar.md#prompt): scalar, string enum, nested record, array, or a reference to another type). It lets a `returns` schema be written once and referenced by name.

```jaiph
type Change = { path: string, note: string? }
type Review = {
  status: "approve" | "reject" | "unsure",
  changes: [Change],
}

export def main(diff) {
  const r = prompt "Review this diff: ${diff}" returns Review
  log "${r.status}"
}
```

| Aspect | Rule |
|---|---|
| Syntax | `[export] type TypeName = <type_expr>` at top level. The `type_expr` grammar (scalars, string enums, nested records, arrays `[T]`, optional `name: T?` fields, references to other types by name) is the one [type grammar](grammar.md#prompt) every type position uses, including `returns`. |
| `type` keyword | **Contextual**, not reserved: it begins a declaration only at top level when followed by `TypeName =`. `const type = …`, a def named `type`, and a parameter named `type` keep working. A `type` inside a def body is `E_PARSE` (`type declarations are top-level only`). |
| Names | A declared `TypeName` must start with an uppercase letter (`E_PARSE` otherwise). This naming rule applies to the declaration only: where a type is used, `string`, `number`, and `boolean` are the scalar keywords, and any other name is a reference resolved as described below. Type names join the per-module [unified namespace](grammar.md#validation-rules), so `type Review` and `def Review` clash (`E_PARSE`). |
| Multi-line | A record may span lines; fields are separated by `,` or a newline, with an optional trailing separator. |
| Resolution | Every type reference must resolve to a local `type` or to `alias.Name` of an imported module's **exported** type. An unknown name is `E_VALIDATE` (listing the types in scope); a non-exported import is `E_VALIDATE` (`"Review" is not exported from module "lib"`). |
| Recursion | A type that refers to itself, directly or through other types, is `E_VALIDATE` (`recursive type "A": A -> B -> A`). |
| Export / import | `export type` makes a type reachable as `alias.Name` from importing modules, the same rule as `export def`. |
| Reserved field names | A record field may not be named `__proto__`, `constructor`, or `prototype` (`E_VALIDATE field name "<name>" is reserved`), in a `type`, an inline type (including one in a `returns`), or a [record literal](#record-literals). See the [validation catalog](grammar.md#validation-catalog). |
| Duplicate field names | A field name may appear only once in a record. A repeated name is `E_PARSE` at the second occurrence: `duplicate field "a" in record type` in a `type` or an inline type (including one in a `returns`), and `duplicate field "a" in record literal` in a [record literal](#record-literals). |

#### What JSON is accepted
{: #what-json-is-accepted}

The same rules apply everywhere text becomes a record, whether it comes from a [prompt](#prompt-agent-interaction) or [script](#script) `returns T`, a typed entry argument, or a typed `mock`:

- A `number` must be **finite** and, if an integer, within the safe range ±(2⁵³−1). `1e400` parses to `Infinity`, and a 17-digit id past that range is `E_VALIDATE`, so declare an out-of-range id as a `string`.
- A `string` or enum value may not contain a **NUL** character or an **unpaired surrogate**.
- `null` means **absent**: allowed for an optional `name: T?` field, a `missing required field` error for a required one, and a type error as an array element or the root. Canonical JSON never contains `null` (absent optionals are omitted).
- **Unknown keys are dropped** (object keys are not themselves validated), and **duplicate keys keep the last value** (`JSON.parse` semantics). The stored value is the canonical copy, not the raw text.

## Def body — step types

There are nine `StepDef` variants. A body line that is not one of these statements is `E_PARSE` (`not a statement; put the command in a script`).

| Type | Surface | Description |
|---|---|---|
| `exec` | call / `prompt` / standalone `match` | Side-effecting managed call statement. The discriminator (call / inline_script / prompt / match) lives in `body.kind`. Carries optional `catch` or `recover`. |
| `const` | `const NAME = <expr>` | Bind a value expression to a name. |
| `return` | `return <expr>` | Set the managed return value. In a [typed def](#def-return-types) the value is checked assignable to the declared return type. |
| `send` | `send <expr> -> channel` | Enqueue a payload on a channel for the current def context. |
| `say` | `log` / `logerr` / `logwarn` / `fail` | `level: "log"` / `"logerr"` / `"logwarn"` / `"fail"`. `level: "fail"` aborts with the message. |
| `if` | `if <condition> { … } [ else if <condition> { … } ]* [ else { … } ]` | Conditional block. A condition is one or more comparisons joined with `&&` / `\|\|`, grouped with parentheses; see [`if`](#if-conditional-guard). |
| `for_each` | `for <iter> in <source> { … }` | Iterate the elements of an array source (`[T]`). A string source is `E_VALIDATE`. See [`for`](#for-iterate-the-elements-of-an-array). |
| `local_decl` | nested `script` / `def` / named `prompt` | A [nested declaration](#nested-declarations) local to the enclosing def (sequential, not hoisted). Nested `const` stays a `const` step. |
| `trivia` | comments, blank lines | Formatter-only. Skipped by the runtime and validator. |

## Value expressions — `Expr` kinds

Every value position (`const` RHS, `return`, `send` RHS, `log` / `logerr` / `fail` argument, and `exec` body) carries an `Expr` of one of nine kinds.

| Kind | Source form | Runtime behaviour |
|---|---|---|
| `literal` | `"…"`, `"""…"""`, `${var}`, post-dedent triple-quoted body | Interpolated against the current scope; `${ref(args)}` performs inline managed calls. |
| `call` | `ref(args)`, `async ref(args)` | Managed def/script call. `async: true` on the `async` capture position. |
| `inline_script` | `` 'body'(args) `` / `<tag>'''...body...'''(args)` | Inline script body emitted as `scripts/__inline_<hash>`. |
| `prompt` | `prompt body [returns <type>]` | Sends body to the agent backend; JSON-quoted in transport. |
| `match` | `match <subject> { … }` | Walks arms top-to-bottom; first match wins. |
| `shell` | Raw shell fragment on a `send` payload | A raw shell fragment (e.g. `send echo "$payload" -> findings`) is a managed shell payload. `send` is the only position that accepts `shell`; it is `E_VALIDATE` anywhere else. |
| `bare_ref` | A bare symbol on a `send` RHS | Always rejected by the validator; preserved so the error can name the symbol. |
| `record_lit` | `{ field: value, … }` | A [record literal](#record-literals); built field by field into a canonical record. |
| `array_lit` | `[ value, … ]` | An [array literal](#record-literals); built element by element. |

## Calls — execute a def or script
{: #run-execute-a-def-or-script}

Invoke a def or script with a **bare call**: the name (or an inline-script body) followed by `()` with any arguments. There is no `run` keyword. `save(path)`, `const x = save(path)`, `return save(path)`, `async save(path)`, and `` 'echo hello'() `` are all calls. `run` is an ordinary identifier — `run()` calls a symbol named `run` — separate from the CLI verb `jaiph run` and the `run.recover_limit` config key.

| Position | Allowed target |
|---|---|
| Bare call | Def or named script. |
| `async` call | Defs and named scripts. Inline scripts not supported. |
| Inline-script call | Allowed. |

Capture rules:

| Callee | Captured value |
|---|---|
| Def | Explicit `return` value of the callee. |
| Named script | Trimmed stdout, or a [record](#script) when the script declares `returns T`. |
| Inline script | Trimmed stdout. |

Call arguments:

| Form | Description |
|---|---|
| `"…"` double-quoted string | Single-line; `${ident}` / `${ident.field}` interpolation allowed. |
| `"""…"""` triple-quoted block | Opens `"""` as the first non-whitespace token on its own line. Body is dedented to the common leading margin. The formatter normalises the result to an inline double-quoted string (intentional — `Arg` nodes do not carry Trivia). |
| Bare identifier | In-scope binding (`const`, capture, parameter). Unknown names are `E_VALIDATE`. |
| Bare dotted `IDENT.IDENT` | Typed-prompt field access. Base must be a typed-prompt capture; field must appear in its `returns` schema (`E_VALIDATE` otherwise). |
| Nested call `ref(args)` | A call in argument position — `foo(bar())`. The inner call is evaluated and its captured value is passed as the argument. |
| Record / array literal | A [data-only literal](#record-literals) `{ … }` / `[ … ]` (no calls or prompts inside); it widens to canonical JSON as the argument. |

Each argument you write becomes exactly one argument to the callee, in order. A quoted argument keeps its exact text, including spaces, commas, quotes, and `)`. An empty string `""` is a real argument, so `show("", "b")` passes two arguments and the first one is empty.

**Hard error contract:** a bare call whose `)` never closes (the file ends or the block closes first) is `E_PARSE`. A line that is not a statement is `E_PARSE` (`not a statement; put the command in a script`). A leading `run` (`run name(args)`, `return run name()`, `const x = run name()`) is `E_PARSE` (`'run' is not a keyword`), and an assignment without `const` (`x = name()`) is `E_PARSE` (`assignment without "const" is no longer supported`). A `return` RHS that is not a string, identifier, call, `prompt`, or `match` is `E_PARSE`.

### Arguments and `stdin`
{: #arguments-and-stdin}

Script arguments arrive as argv (`$1`, `$2`, … in bash, or `sys.argv` in Python). argv and the environment together are bounded by the OS `ARG_MAX` limit, which is about 1 MB on macOS, so the spawn fails when an argument is too large. To pass a large or arbitrary value to a **script**, connect it to the call's stdin with the `stdin <value> -> ref()` form, as in `stdin content -> save_string_to_file(path)`. The value can be a string (bare identifier, `${…}` interpolation, or double-quoted), an output handle ([Value types](#value-types)) such as a `recover` / `catch` binding, or a **one-hop producer call** `stdin <call>() -> ref()` (the producer may be a def or a script). Jaiph writes the bytes to the script's stdin as UTF-8, never as argv, so the transfer is not bounded by `ARG_MAX`; a handle or producer streams from disk without being slurped into memory first.

The `stdin <value> ->` prefix precedes the call; a `const` capture (`const out = stdin content -> save(path)`) and a trailing `catch` / `recover` on the call both attach as usual. Once a value is a `const` string it is already slurped — `const x = fetch_log()` then `stdin x -> ref()` sends the in-memory string, whereas `stdin fetch_log() -> ref()` streams. The connect **target** is legal only on a call to a script, named or inline (`` stdin content -> 'cat'() ``), and Jaiph rejects it anywhere else:

- A def or other non-script target is `E_VALIDATE`.
- `async` with `stdin` (either order) is `E_PARSE` (`async is not supported with stdin`).
- `stdin` with no value, or without a `-> ref()` target, is `E_PARSE`.

Chain more stages with `->` to build a **pipeline**, as in `stdin gen() -> upper() -> count()`. A pipeline is any `stdin` form whose producer is a call, or that has two or more `->` stages. A plain `stdin <value> -> script()` (one value, one script) is the connect form above, not a pipeline. The producer (left of the first `->`) is a value or a call to a **def or script**. Every stage after the first `->` is a **script** (named or inline), so a def in a consumer slot is `E_VALIDATE`. The script stages run **concurrently**: each stage's stdout streams into the next stage's stdin through a bounded, backpressured buffer, so producer and consumer overlap and no uncaptured stage's body is ever slurped into memory or spooled to a temp file and reread — a stage's `.out` capture ([Value types](#value-types)) is written straight to disk for audit, never also held as a string. A def producer is not a single process, so it runs to completion first and streams its on-disk handle in. Each script or def stage is its own step in the progress tree. If any stage exits non-zero the pipeline fails with that stage's error; a later stage that already started just reads end-of-input from the failed upstream. If a downstream stage stops reading — it exits early (e.g. `head -c 10`), its stdin EPIPEs, or it fails to spawn (a missing interpreter) — the upstream stage is **no longer back-pressured**: it drops the stage-to-stage tee and keeps draining to its own `.out` capture only, so it runs to completion (its `.out` stays the full output) instead of blocking until the idle-output kill. A `const` or `return` names and slurps the **last** stage, as in `const n = stdin gen() -> count()`, so the last stage should reduce. A pipeline takes **no** `recover` (`E_PARSE`). A one-shot `catch` is allowed and runs once for the failing stage.

This is a connect form — not a shell pipe (`|`) and not a `run` suffix. argv stays the default channel for small arguments, and a large argument is never moved to stdin for you.

### Inline scripts

Inline scripts embed a script body in a step without a separate `script` definition. Use single quotes for one-liners and triple single quotes for multiline bodies. A one-liner cannot contain `'`; use a block. To run the body with something other than bash, write the interpreter name directly before the opening quote.

```jaiph
'echo hello'()
const x = 'echo captured'()
const y = 'date +%s'()
'echo $1-$2'("hello", "world")   # => hello-world
node'console.log(process.argv[2])'("hi")
python3'''
print("hi")
'''()
```

| Aspect | Rule |
|---|---|
| One-liner | `'…'()`. No `'` in the body and no escapes. `${…}` Jaiph interpolation is `E_PARSE`. Use `$1`, `$2`, …. One-line backticks are `E_PARSE`. |
| Fenced form | `${…}` passes through to the shell. Triple backticks and one-line backticks are `E_PARSE`. |
| Interpreter tag | Optional, written directly before the opening quote on either form: `python3'…'()`, `node'''…'''()`. Maps to `#!/usr/bin/env <tag>`. A tag after the opening quotes (`'''python3`) is `E_PARSE`. |
| Mixing interpreter tag + manual shebang | Error. |
| As a call argument | A one-liner can be passed as an argument: `show('echo hi'())`, `show(python3'print(1)'(x))`. It runs first and its output becomes the argument. The compiler checks it like any other call. |
| Default shebang | `#!/usr/bin/env bash` when neither tag nor `#!` line is present. |
| Emitted name | `scripts/__inline_<12-hex>`; deterministic across runs. |
| `catch` / `recover` | Allowed on a standalone call step with inline-script body. Forbidden on inline scripts in `log` / `logerr` / `logwarn` / `return` / `const` RHS. |
| Subprocess env | Same sterile env as named scripts, minus `use` (inline scripts cannot request host keys). Module `const` values are not auto-exported — pass via `$1`, `$2`. |
| `async` | Not supported. |

### Typed script results
{: #script}

A `script` (named or `import script`) may declare the record type its stdout must parse into, with `returns T` — the same unquoted type a [prompt](#prompt-agent-interaction) uses (`returns { ok: boolean }`, `returns TypeName`, `returns alias.Name`), over any [type](#type-declarations). A script may also return a list, written `returns [T]`. The item type `T` can be `string`, `number`, `boolean`, an enum, a record, or a named record type (`returns [Item]`). A named list type works too, so `type Names = [string]` allows `returns Names`. Only a script can return a list; a prompt's `returns` is always a record (`E_VALIDATE returns type string must be a record or a list` on a script that returns `string`, at the type). Placement follows a named prompt: on the body line for a one-liner (`script load = 'cat config.json' returns Config`), on the line after the closing `'''` for a fenced body. A one-liner may also put it on the next line, as a fenced body does, and `jaiph format` keeps the written placement. A nested script accepts it too; an inline `'…'(args)` script cannot (`E_PARSE` — name the script to declare its result type).

When the script exits 0, its **trimmed stdout must be exactly one JSON value matching `T`** — strict, with no fenced-block or prose extraction (that stays specific to prompts, because agents wrap JSON in prose and scripts should not). Invalid JSON or a shape mismatch fails the step with a message naming the declaration and the JSON path (`script "load" returns Config: …`; for a list, the item index, as in `script "names" returns [string]: [1] expected string, got number`); the failure is deterministic and not retried, so [`catch` / `recover`](#catch-and-recover) handle it like any failed step, and the message is part of the binding they receive. A non-zero exit fails exactly as an untyped script, without parsing.

A call to a typed script yields a [record](#value-types) of type `T` (a list for `returns [T]`, which iterates with `for` and fills a `[T]` parameter): `const c = load()` binds `c` as a record, `c.field` access is checked at compile time, and the record widens to canonical JSON wherever a string is expected. `async load()` is a handle that resolves to the record. Because the result is a record and not a byte stream, a typed script cannot be a `stdin` producer or a non-final [pipeline](#run-execute-a-def-or-script) stage (`E_VALIDATE`); as the final stage (`stdin x -> load()`) it is allowed and yields the record.

### `def` return types
{: #def-return-types}

A `def` may declare the record type it returns with `: type_expr` between `)` and `{` — `def review(diff): Review {` (also with `export` and on nested defs), over any [type](#type-declarations). A caller of a typed def gets a record of type `T` and reads its fields with full checking. A caller of an untyped def gets a plain string.

- **Every `return` is checked.** In a typed def, every `return` — including one inside a `catch` / `recover` body that returns from the def — must be assignable to `T`. A record literal in a `return` is checked field by field against `T`. A plain-string return is `E_VALIDATE` (`def "review" returns Review, got string; text becomes a record only through a prompt or script that declares returns Review`): a string never becomes a record, so the record must come from a typed `prompt` / `script` capture or a [record literal](#record-literals). A record of a different shape is `E_VALIDATE` naming the first differing field. The runtime checks the returned value again when the def finishes. A value whose JSON type does not match `T`, such as a string where `T` declares a `boolean`, fails the def and names the field (`def "copy" returns C: ok expected boolean, got string`). This catches a mismatch the compiler could not see, for example in a run that skipped validation.
- **Definite return.** A typed def must definitely return: its body contains a top-level `return` or `fail`, or an `if` with an `else` where every branch definitely returns. A def that can finish without returning is `E_VALIDATE` (`def "review" declares : Review but can finish without returning one`). The message names the declared type as written, including a trailing `?` (`: Review?`).
- **Typed callers.** `const r = review(diff)` and `alias.review(diff)` bind a record of type `T`, so `r.field` access is checked. A `number` or `boolean` return binds that JSON value, so `const n = count()` of `def count(): number` copies into a record literal as `3`, not `"3"`. The def can also return the literal directly, as in `return 3` or `return false`, the same way `const n: number = 3` binds a number. `async review(diff)` is a `Handle<T>` that resolves to the record. The record widens to canonical JSON wherever a string is expected; an entry def's typed return is written to the return file as canonical JSON.

An untyped def is unchanged: its result is a string / output handle, and `return r` of a record binding widens to canonical JSON for the caller.

### Typed parameters
{: #typed-parameters}

A `def` parameter may declare a record type with `: type_expr` — `def apply(r: Review, note)`, over any [type](#type-declarations). An unannotated parameter is `string`, as before; a trailing `?` makes it **optional**, and a `= default` gives it a **default** (both below). A named [prompt](#named-prompts) parameter is text, so a bare typed prompt parameter is `E_PARSE` (`prompt parameters are text`); the one exception is a **defaulted** parameter, which carries a type so its default can be checked (`prompt greet(name: string = "world")`).

- **Checked at the call site.** Each argument bound to a typed parameter must be assignable to the parameter type (same rule as a [typed return](#def-return-types) and an [annotated const](#const-bind-a-value)). A [record literal](#record-literals) argument is checked field by field; a record binding or a typed call result is checked by shape; a string argument is `E_VALIDATE` (`argument "r" of "apply" is Review, got string; text becomes a record only through a prompt or script that declares returns Review`). This applies to direct, `alias.`, and `async` calls. A record argument passed to an **untyped** parameter widens to canonical JSON (allowed).
- **Typed inside the def.** Inside the def the typed parameter has its declared type `T`. A record parameter is a record binding, so `r.field` access and enum-field comparisons are checked exactly like a typed capture; a scalar, enum, or array parameter carries that static type, so `const m: number = n`, `return { count: n }`, and a typed `return` all type-check (an optional `T?` parameter needs `?? <default>` first).
- **Parsed at the entry.** When a typed-parameter def is the run target — `jaiph run file.jh args…`, a `jaiph serve` HTTP run, or a `jaiph mcp` tool call — the runtime reads each typed argument before the first step. A `string`, `string?`, or string-enum argument is taken as **raw text**, never JSON-decoded (an enum checks the raw text against its members); every other typed argument must be exactly one JSON value matching `T` (the strict [script-result rule](#script), no prose extraction). Taking a value from outside the program this way is the one place outside prompts and scripts where text becomes a record. A failure exits non-zero, names the parameter (`argument "n": expected number, got "x"`), and runs no step. On a `jaiph run` command line a raw-text parameter is quoted exactly like an untyped one (see [`jaiph run`](cli.md#jaiph-run)); `jaiph serve` and `jaiph mcp` carry JSON values, where a string field is a JSON string.
- **Optional parameters.** A parameter whose type ends in `?` is optional (`def greet(name: string?)`, `def take(r: Review?)`, `def tag(tags: [string]?)`); the stored type is the definite `T`. There is no untyped optional form: `name?` and `name?: T` are `E_PARSE` (`optional is written on the type: name: string?`). Optional parameters must come after every required one (`E_PARSE` — `optional parameters must come after required ones`). Inside the body an optional parameter is a [`T?` value](#optional-values): a bare use needs `?? <default>`. At a call site an optional parameter is an optional slot that accepts a `T?` or a `T` argument as it is; a required or untyped parameter still needs `??` on an optional argument. Trailing optional arguments may be omitted — fewer than the required count is the usual arity `E_VALIDATE`. Absence passes through a def-call argument unchanged (never as `""`). When the def runs as an entry (`jaiph run`, `jaiph serve`, `jaiph mcp`), a missing required argument fails before the first step with `missing argument "<name>"` on the same path as a typed-argument error; a missing optional one is absent, and an explicit `""` is a present empty string for `string?` (a parse error for a `number?`, record, or array type). For how a `jaiph mcp` or `jaiph serve` client omits it, see [MCP server — input and result](mcp.md#5-understand-the-input-and-result) and [Serve defs over HTTP](serve.md#2-discover-and-invoke-a-def).
- **Parameter defaults.** A parameter may carry a default with `name: T = default` (`def greet(name: string = "world", punct: string = "!")`). The type is **required** — an untyped `name = "x"` is `E_PARSE` (`a parameter default needs a type: write name: string = "x"`) — and must be definite: `name: T? = x` is `E_PARSE` (`a parameter is either optional (T?) or has a default, not both`). The default takes the same forms as a [`??` default](#optional-values) — a string / number / boolean literal, a record / array literal, or the name of a module-level `const` — and must be assignable to `T` (`E_VALIDATE` otherwise; a non-const name is `E_VALIDATE`). Defaulted parameters join the same trailing group as optional ones (required parameters first, then defaulted and `T?` in any mix). **Inside the body the parameter is the definite `T`** — no `??` is needed. At a call site a defaulted parameter is an optional slot: a trailing argument may be omitted (the arity `E_VALIDATE` for too few counts only required parameters; too many is still an error), and a `T?` argument is accepted — an absent one falls back to the default at the call that binds it, so absence never reaches the body. Choose a default when the body wants a definite value with a sensible fallback (`greet()` just works); choose `T?` when the body must distinguish "absent" from any value. As an entry (`jaiph run`, `jaiph serve`, `jaiph mcp`) an omitted argument takes the default and an explicit `""` is a present empty string for `string` (see [`jaiph run`](cli.md#jaiph-run), [MCP](mcp.md#5-understand-the-input-and-result), and [serve](serve.md#2-discover-and-invoke-a-def)).

### `async` — concurrent execution with handles
{: #run-async-concurrent-execution-with-handles}

`async ref(args)` starts the callee concurrently and returns a `Handle<T>` immediately. `T` is the same type a synchronous call would return.

```jaiph
export def main() {
  async lib.task_a()
  const h = async lib.task_b()
  log "${h}"      # forces resolution of h (blocks until task_b finishes)
}
```

| Aspect | Behaviour |
|---|---|
| Resolution trigger | First non-passthrough read — string interpolation, argument to a call, comparison in `if` / `match`, an interpolated prompt body embedding `${h}` in a larger string (a bare `prompt ${h}` streams instead — see [Value types](#value-types)), channel `send` payload referencing `${h}`, or `const copy = h` (bare-identifier RHS desugars to `"${h}"`). |
| Passthrough | Initial capture (`const h = async foo()`), bare `async` with no capture name. |
| Implicit join | When the enclosing `executeSteps` scope exits, all remaining unresolved handles created there are joined. Failures aggregate like a synchronous step. |
| `recover` / `catch` | Both work with the statement form of `async`, and `recover` uses the same retry-limit semantics as non-async `recover` (`run.recover_limit`). A captured `const h = async foo()` cannot carry `catch` / `recover`. Wrap the target in a def if you need them on a captured handle. |
| Inline scripts | Not supported with `async`. |
| Progress display | Each branch is prefixed with subscript digits (₁, ₂, …) at the call site's indent level, in dispatch order. Nested branches get their own numbering scope. |

A call field in a record or array literal can also be `async`, which starts that field concurrently with the others. See [Record literals](#record-literals) for that form, [Run work concurrently](async.md) for the operator recipe, and [Spec — Async Handles](spec-async-handles.md) for the value model.

## `catch` and `recover`

Both attach to a call (any form). The binding is an **output handle** for the failed step's **stdout then stderr merged into one stream** ([Value types](#value-types)) — not a path and not an eager string. Force it and it slurps the merged **contents** (`logerr "${failure}"`, a call argument, an `if` subject); connect it and it streams (`stdin failure -> tail_log()`), so a multi-megabyte failed log never hits `ARG_MAX`. When the failure is a typed [`script`](#script) or [`prompt`](#prompt-agent-interaction) `returns T` check (invalid JSON or a shape mismatch), its validation message is appended as the last line of the stderr part. The binding then holds the raw output first and the reason the shape check failed after it, so a repair body can show both. A typical Unix failure writes the useful text to stderr, so the merge means `${failure}` is non-empty even when the producer never did `2>&1` (that redirect stays legal and gives chronological interleave when the author wants it). The handle's bytes live in one on-disk capture; the recovery body never sees a `.jaiph/runs/…/NNNNNN-*.out` path.

```jaiph
check_report_exists() recover (failure) {
  logerr "report.txt is missing"
  stdin failure -> tail_log()
}
```

| Form | Loop | Allowed on |
|---|---|---|
| `catch (name) <body>` | Runs the recovery body once on failure. | a call (sync and async). |
| `recover (name) <body>` | Retries the target after each repair body until success or `run.recover_limit` (default `10`). | a call (sync and async). |

```jaiph
deploy() catch (err) rollback()

deploy(env) recover(err) {
  logerr "deploy failed; see ${err}"
  auto_repair(env)
}
```

Validation rules:

| Rule | Behaviour |
|---|---|
| Binding required | Exactly one binding. Bare `catch` / `recover` is `E_PARSE`. |
| Binding scope | The binding is visible in the whole `catch` / `recover` body. That includes a `catch` / `recover` nested inside it, which can read both bindings, and a nested `def` or `prompt` declared in the body, which reads the binding like any other [enclosing name](#nested-declarations). |
| Argument placement | All call arguments inside `()` before `catch` / `recover`. |
| Mutual exclusion | A single call step accepts `catch` or `recover` but not both. |
| Inline-script position | `catch` / `recover` only on standalone call steps. Forbidden on inline scripts in `log` / `logerr` / `logwarn` / `return` / `const` RHS. |

Inside a [`fold`](#fold) body, `return` yields the next accumulator rather than returning from the enclosing def — the one position where `return` differs from a def body.

## `prompt` — agent interaction {#prompt-agent-interaction}

Sends text to the configured agent backend. The body can take one of these forms:

| Body form | Syntax |
|---|---|
| Single-line literal | `prompt "Review the code"` |
| Identifier | `prompt my_text` (`my_text` must be in scope) |
| Bare ref | `prompt ${my_text}` or `prompt ${result.field}` — equivalent to identifier form |
| Triple-quoted | `prompt """\nMultiline body with ${vars}\n"""` |
| Named invocation | `prompt analyze(log)` — invokes a [named prompt](#named-prompts) definition. Parentheses select the invocation; bare `prompt analyze` (no `()`) stays the identifier form above. |

| Aspect | Rule |
|---|---|
| Capture | `const name = prompt …`. `name = prompt …` is `E_PARSE`. |
| Typed `returns` | An unquoted record type `{ field: type, … }`, written like a [`type` declaration](#type-declarations); fields are separated by `,` or a newline, and a trailing separator is allowed. A field type is `string` / `number` / `boolean`, a named type, a **string enum** — a union of quoted literals (`status: "approve" \| "reject" \| "unsure"`), a **nested record** (`meta: { owner: string }`), or an **array** `[type]` whose element is any type: a scalar, an enum, a record, or another array (`tags: [string]`, `grid: [[number]]`, `key_changes: [{ path: string, start: number, note: string }]`). Records and arrays nest to any depth. A field written `name: type?` is **optional** (the `?` is a suffix on the whole field type): a key that is absent or `null` counts as absent. The agent's value must match or the step fails deterministically (not a transport retry): an enum value must be exactly one of the literals, an array must be a JSON array of matching elements (an empty array is allowed), and a required field that is absent or `null` fails. Unknown keys are dropped. The checked value is stored as canonical JSON — compact, keys in declared order, absent optional fields omitted — so `${result}` prints the same bytes on every run. A malformed type — an empty union, a trailing `\|`, an unterminated or empty bracket, postfix `[]` — is `E_PARSE` at the offending token, and so is the old quoted spelling `returns "{ … }"` (`returns takes an unquoted type, not a string: returns { … }`). |
| Named-type `returns` | `returns` also accepts a reference to a [named type](#type-declarations): `returns Review` or `returns lib.Review`. The resolved type is used for the schema instruction and validation exactly like an inline record, and must be a record (`E_VALIDATE returns type "<T>" must be a record`). Compile-time `${r.field}` checks work on both forms. |
| Capture required when `returns` | `prompt … returns T` without `const` is `E_PARSE`. |
| Dot notation | Deep field access `result.a.b.c` (any depth), checked segment by segment wherever `IDENT.IDENT` is accepted: `${…}` inside strings, bare in `return`, call arguments, and `if` / `match` subjects. The base must be a record binding (a typed-prompt capture, a [record literal](#record-literals), a `const r2 = r` copy, or a required record / array field of one). An unknown segment, or a non-`length` field on an array (`r.list.x`), is `E_VALIDATE`. Reaching through an **optional** segment keeps the whole path optional (`T?`, map semantics): an optional field path reads to `T?` and needs `?? <default>` to become a definite `T` — see [Optional values](#optional-values), whose full rule is owned by the [design doc](https://github.com/jaiphlang/jaiph/blob/main/design/2026-12-05-typed-records.md). Unquoted `${result.field}` in call-argument position is `E_VALIDATE`. A scalar or enum field reads as its text (`number` as JSON number text, `boolean` as `true` / `false`); a record or array field reads as **canonical JSON** in a string context. `const r2 = r` and `const f = r.meta` (a required record field) keep the record type, so later field access stays legal. In `if s == "x"` / `!=` and in `match s { … }` where `s` is an **enum-typed field**, every string literal must be one of the enum's values (`E_VALIDATE` lists them); regex comparisons and regex arms are not checked. Comparing the whole record or array (`if r == …`, `match r { … }`) is `E_VALIDATE` — compare a field. |
| Indexing | `xs[i]` reads an array element wherever a field path is accepted. The result has the optional type `T?`, so a definite use needs `?? <default>` (`r.list[0] ?? "none"`), exactly like an optional field; indexes chain (`m[0][1]`, `r.rows[0].cells[2]`) and chaining maps over absence (`r.items[0].name ?? ""`). The index is a non-negative integer literal or a `number`-typed name; an out-of-range, negative, or non-integer index is **absent** at runtime, never a failure. Indexing a non-array (`s[0]` on a string) and a non-number index (`xs[k]` where `k` is a string) are `E_VALIDATE`. |
| Length | `xs.length` on an array-typed value has the definite type `number` (no `??`). `.length` is only valid on arrays: on a record it is ordinary field access (a field named `length` keeps working), and on a string it is `E_VALIDATE`. On an optional array (`r.tags` of type `[string]?`), `r.tags.length` maps to `number?` and needs `?? <default>` (`r.tags.length ?? 0`). |
| Join | `xs.join(sep)` joins an array into a `string` wherever `xs.length` is accepted (`${…}`, `const`, `if` / `match` subjects, call arguments, literal fields, `return`, `send`). `sep` is a double-quoted string literal (ordinary escapes, so `"\n"` is a newline; no interpolation inside it) or a `string`-typed name. A literal separator holding a double quote (`"\""`) cannot be used inside `${…}` or in a `const`, `return`, or `send` value, because those read the path through string text. There it is `E_PARSE`, so bind the separator to a name first (`const dq = "\""`, then `xs.join(dq)`). A wrong argument count (`xs.join()`) is `E_VALIDATE`, and the message says what the method takes. The element type must be `string`, `number`, `boolean`, or a string enum — `number` / `boolean` print as their canonical JSON text; a record or array element is `E_VALIDATE` (`join needs scalar elements; map them first, for example [x.name for x in xs].join(", ")`). The result is `string`; an empty array joins to `""`. Like `.length`, `.join` is array-only: on an optional array (`[string]?`) it maps to `string?` and needs `?? <default>` (`r.tags.join(", ") ?? ""`); a field named `join` stays ordinary field access (`r.join`, no call), and `.join(…)` on a string or record is `E_VALIDATE`. |
| Lines and split | `s.lines()` and `s.split(sep)` turn a `string` into a `[string]`, so they are the inverse of `.join`. `.lines()` splits on `\n` and treats a `\r\n` line ending as one. A lone `\r` is not a line ending and stays in the text. One trailing newline does not add an empty last element (`"a\nb\n"` gives `["a","b"]`), `""` gives `[]`, and empty lines inside the text are kept (`"a\n\nb"` gives `["a","","b"]`). `.split(sep)` splits at every `sep` and keeps empty pieces (`"a,,b"` gives `["a","","b"]`, and `""` gives `[""]`). `sep` takes the same forms as the `.join` separator. A wrong argument count (`s.split()`, `s.lines(",")`) is `E_VALIDATE`, and the message says what the method takes. An empty literal separator is `E_VALIDATE`, and a separator name that holds `""` fails the step at run time (`.split(sep): the separator "sep" is empty`). The text is split as is and is never parsed as JSON. Both forms work wherever `.join` works and wherever an array source is accepted: `for l in out.lines() {`, comprehensions (`[l for l in out.lines() if l != ""]`), `fold`, `.length`, indexing (`out.lines()[0] ?? ""`), and chaining (`out.lines().join(", ")`). The receiver is a string binding (an untyped capture or parameter, or a `const` string) or a string or enum field. On an optional `string?` the result is `[string]?` and needs `?? []`. On a record, array, number, or boolean it is `E_VALIDATE`, and the message names the type (`.lines() needs a string; "<name>" is an array; to make a string from it use .join(sep)`). A field named `lines` or `split` without `()` stays ordinary field access. |
| Transport retry | Transport failures retry on a backoff schedule; deterministic post-processing failures do not. See [Configuration — Prompt retry on transport failure](configuration.md#prompt-retry-on-transport-failure). |

Enum literals inside the type are ordinary quoted strings, and a long record may span lines:

```
const review = prompt "Review this change" returns {
  status: "approve" | "reject",
  key_changes: [{ path: string, start: number, note: string }],
}
if review.status == "approve" {
  ship("${review.key_changes}")
}
```

### Named prompts

A **named prompt** is a module-level, parameterised prompt definition — the same shape as `script` / `def`, sharing the one namespace:

```
prompt analyze_ci(log) use GITHUB_TOKEN = """
  Look at this CI log:
  ${log}
"""
returns { summary: string }

export def main() {
  const log = fetch_ci_log()
  const result = prompt analyze_ci(log)
  return result.summary
}
```

| Aspect | Rule |
|---|---|
| Body | Same forms as an anonymous `prompt` step — double-quoted single line or `"""…"""`. No script fence. `${name}` in the body resolves against the prompt's own parameters and module-level `const`s (caller locals are not visible). |
| `returns` | Optional, on the definition (not the call site), same schema rules as a step-level `returns`. Invoking a `returns` named prompt without a `const` capture is `E_PARSE`. |
| `export` | Allowed (`export prompt …`), same visibility rules as `export script` / `export def`. |
| Invocation | `prompt name(args)` or `const x = prompt name(args)`; `prompt name()` for zero args. Bare `prompt name` (no `()`) is the identifier-as-body form. A bare call `name()` on a named prompt (without `prompt`) is `E_VALIDATE`. Arity must match (`E_VALIDATE`), including `()`. |
| `use KEY` | Same clause, reserved-key rules, and `--env` grant as `use` on a script. The requested keys are injected into that invocation's **agent** subprocess on top of the sterile prompt env; anonymous `prompt "…"` steps never receive `--env` secrets. Backend credentials (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, …) stay the default and are not written as `use`. An [`env` binding](#the-env-clause) can replace that default for one prompt. Ungranted `use` keys fail `jaiph run` / `serve` / `mcp` preflight with `E_ENV_MISSING`; `jaiph test` does not hard-fail. |

### Nested declarations
{: #nested-declarations}

A def body may declare a **nested** `const`, `script`, `def`, or named `prompt`
— the same surface as at module level — to scope a helper to the one def that
uses it instead of the module namespace:

```
export def main() {
  const greeting = "hi"

  script shout = 'echo "$1"'

  def helper(name) {
    return "helped-${greeting}-${name}"
  }

  prompt describe(x) = "Describe ${greeting} for ${x}"

  const h = helper("bob")
  shout(greeting)
}
```

| Aspect | Rule |
|---|---|
| Where | `const` / `script` / `def` / named `prompt` inside a def body. **No `export`** (`E_PARSE`). `import` and `channel` stay module-level; a def-level `config` block is separate metadata that must precede the first step. Inside a **nested** def — including `if` / `for` / `catch` / `recover` bodies — `import` / `import script` and a `config { … }` block are `E_PARSE` (same class as `export`), never silent shell lines. |
| Scope | Sequential local binding, **not hoisted**: visible only in the declaring body and only **after** its declaration (using it earlier is `E_VALIDATE`). Reusing any name visible at the declaration is `E_VALIDATE` ([No shadowing](#no-shadowing)). |
| In-branch decls | A nested `const` / `script` / `def` / `prompt` **is allowed** inside an `if` / `else` / `else if` / `for` / `catch` / `recover` body, and is **block-scoped to that body**: after the branch ends the name is out of scope, so a later call / `prompt` / `${name}` / bare arg naming it is `E_VALIDATE`. Each body is its own scope — `if { script s = … }` and `else { script s = … }` are two independent locals (not a collision), and a `${r.field}` typed by a `returns` prompt captured inside a branch is legal only within that branch. |
| Name reuse | A nested name may not reuse a module-level name or an enclosing def / branch name ([No shadowing](#no-shadowing)). Another def cannot call / `prompt` a name declared only inside a different def (`E_VALIDATE`). |
| Calls | `name(args)` for a nested script or def (`async name(args)` allowed for a nested def); `prompt name(args)` for a nested named prompt. |
| Nested `def` | Interpreted in-process; interpolates the enclosing def's params and `const`s (lexical scope), including record consts and the failure binding of an enclosing `catch` / `recover` body, plus its own params, which may not reuse an enclosing name ([No shadowing](#no-shadowing)). An enclosing `const` is visible only if declared before this nested `def`; a `${…}` of a later enclosing `const` is `E_VALIDATE` (unknown identifier). Does not inherit a parent `use`. A nested `def` may call **itself** (self-recursion, bounded by the runtime recursion-depth cap); it may **not** call a sibling nested `def` declared later in the same body (still `E_VALIDATE` unknown local — declarations are sequential, not hoisted). The body reads each enclosing name with the value and type it has at the `def` line. |
| Nested `prompt` | Body interpolated at invocation from the enclosing scope (params and an enclosing `catch` / `recover` binding visible, plus enclosing `const`s declared before this nested `prompt` — a `${…}` of a later one is `E_VALIDATE`) plus its own params, which may not reuse an enclosing name. Like a nested `def`, it reads the enclosing names where it is declared. Its `use` / `env` clause is the only extra host-key injection for that agent spawn; an `env` binding may read an enclosing `const` declared before the nested `prompt`. |
| Nested `script` | Still a subprocess: enclosing bindings are **not** auto-exported into its env — pass argv (`inner(param)` → `$1`). Sterile env + its own `use` / `env` clause + `--env` grant, same as a module-level script; an `env` binding may read an enclosing `const` declared before the nested `script`. |

## `const` — bind a value

```jaiph
const tag = "v1.0"
const message = """
  Hello ${name}
"""
const result = helper(arg)
const check = validator(input)
const answer = prompt "Summarize"
const label = match status {
  "ok" => "success"
  _ => "failure"
}
const r = { status: "approve", changes: [] }
const t: Review = { status: verdict.status, changes: [] }
```

| RHS form | Notes |
|---|---|
| Double-quoted string | Single-line. A double-quoted value does not span lines. Use a triple-quoted block for multiline text. |
| Triple-quoted block | Multiline; supports `${…}`. |
| Call / `async` call | Managed capture — `const x = helper(arg)`, `const h = async task()`. |
| `prompt` (any body form) | Optional `returns` schema. |
| `match` expression | Walks arms; first match wins. |
| [Record / array literal](#record-literals) | `{ field: value, … }` / `[ value, … ]`. Fields may hold producing values (calls, prompts). |
| Annotated `const name: T = value` | A compile-time [assignability](#record-literals) check over any value; the binding gets type `T`. A string value for a record type is `E_VALIDATE`. |
| Bare token | A single token with no whitespace: an identifier or `IDENT.field` (desugars to `"${…}"`) or a number (its literal text). Anything longer must use another form. |
| Quoted string followed by more text (`"a" + a`, `"a" > out.txt`) | `E_PARSE` (`unexpected content after string`) at the trailing text — use `"${name}"` interpolation to build strings. |
| Leading `await` (`const x = await f()`) | `E_PARSE` (`"await" is not a keyword`) — call the def directly. |
| Leading `run` (`const x = run ref()`) | `E_PARSE` (`'run' is not a keyword`) — capture the call directly. |
| Any other expression (an operator, a redirect, two words) | `E_PARSE` (`invalid const value`) at the first offending character. |
| `$(…)`, `${var:-fallback}`, etc. | `E_PARSE` in `const` RHS. |

### No shadowing

Every binding is immutable, and within one file a name means one thing wherever it is visible. A binding is a def or `prompt` parameter (module-level or nested), a `const`, a capture, a `for` / comprehension / `fold` variable, a `catch` / `recover` binding, or a nested `def` / `script` / `prompt` name. It may not reuse a name visible where it is declared: one of the module's own top-level names (`const`, `def`, `script`, `prompt`, `channel`, import alias, `type`) or any enclosing binding up the scope chain. A reuse is `E_VALIDATE` at the new binding, naming the earlier one (`name "x" is already bound as parameter at file.jh:1; pick another name`). Rename the new binding to fix it.

Scopes that never see each other may use the same name. Two defs may each have `const out`, an `if` arm and its `else` arm may each declare `const msg`, and a `const` after a block may reuse a name declared only inside that block. A nested `def` may call itself, and an enclosing `const` declared after a nested `def` is not visible to it, so the two never collide. Another file's names are reached as `alias.name` through an import, so they never collide either.

A `const` is sequential, not hoisted: naming it before its declaration is `E_VALIDATE` (unknown identifier) in a `${…}` interpolation, a call or `prompt` argument, and an `if` / `match` subject, not only in a call or `prompt` target.

### Module-level `const`

A top-level `const` holds either a string (double-quoted, triple-quoted, or a bare token) or a [record / array literal](#record-literals). A literal suits configuration that is structured data, e.g. an ordered list of agents per tier. The data then stays in one place, with no script that parses a string and no def that returns the literal:

```jaiph
type Agent = { backend: "claude" | "cursor", model: string }
type Tier = { name: "deep" | "quick", agents: [Agent] }

const roster: [Tier] = [
  { name: "deep", agents: [{ backend: "claude", model: "opus" }] },
  { name: "quick", agents: [{ backend: "claude", model: "sonnet" }] },
]

def pick(tiers: [Tier] = roster): string {
  return tiers[0].agents[0].model ?? "sonnet"
}
```

| Aspect | Rule |
|---|---|
| Literal | The same grammar as a def-level literal, single- or multi-line, but **data only**: a call, `prompt`, inline script, comprehension, `??`, or `${call()}` capture anywhere inside is `E_PARSE` (`a module-level const holds data only; compute the value inside a def`). A reference (a bare name, a dotted path, or a `${…}` in a string) must name a module `const` declared before it (`E_VALIDATE` otherwise). |
| Type | `const name: T = …` checks the literal is assignable to `T`, with the same rules and messages as an [annotated const](#record-literals), and binds type `T`. Without an annotation the binding has the literal's inferred type, so an unannotated `[]` is `E_VALIDATE`. An annotation on a string value is `E_PARSE`. |
| Use | In every def and named prompt of the module the name is a record / array binding: field access, indexing, `.length`, `.join`, `for`, comprehensions, typed call arguments (checked like any record), `${…}` (canonical JSON), a `??` default, and a [parameter default](#typed-parameters). No parameter or def-level binding may reuse its name ([No shadowing](#no-shadowing)). |
| Visibility | Like every module `const`, it is not importable: `lib.roster` from another module is `E_VALIDATE`. |
| Runtime | Each module's literal consts are built once per run, before the entry def, in declaration order. Building one runs no step, so it adds nothing to the run tree, however many defs read it. |

## `return` — managed return value

```jaiph
return "success"
return "${result}"
return response                  # sugar for return "${response}"
return helper()
return check(input)
return match status { "ok" => "pass", _ => "fail" }
return prompt "summarize ${log}"
return 'cat report.txt'()
```

| Form | Notes |
|---|---|
| String / triple-quoted | Verbatim with interpolation. |
| Bare identifier | Sugar for `return "${ident}"`. Unknown identifier is `E_VALIDATE`. |
| `return ref()` | Managed direct return. Requires `()`. `return helper` without parens is `E_PARSE`; leading `return run helper()` is `E_PARSE` (`'run' is not a keyword`). |
| `` return '…'(args) `` | Inline-script direct return. |
| `return match … { … }` | Match expression as the return value — compact one-line or multiline `{` opener. `return` inside an arm body is forbidden. |
| `return prompt …` | Prompt expression as the return value (same body forms as `const x = prompt …`). |
| [Record / array literal](#record-literals) | `return { field: value, … }` / `return [ value, … ]`, with the same field forms as a `const` literal. |
| Number / `true` / `false` | `return 3`, `return -1.5`, `return false`: the JSON value, in a [typed def](#def-return-types) whose type accepts it (`: number`, `: boolean`, or their `?` forms). An untyped def returns text, so a bare number or boolean there is `E_VALIDATE` (`def "f" has no return type, so return 0 needs one: def f(…): number; or return "0" for text`). |
| Position | Only in `def` bodies. Script bodies use `echo`/`printf`; bare `return 0` / `return $?` in a script are shell exit codes. |

## Record literals

A program builds a record with a literal `{ field: value, … }`, and an array with `[ value, … ]`, nested to any depth. A literal is how a program makes a record from scratch. A string is never converted to a record, which happens only through a [`prompt`](#prompt-agent-interaction) or [`script`](#script) that declares `returns`. Fields are separated by `,` or a newline, and a trailing separator is allowed.

```jaiph
const r = {
  status: "approve",
  changes: [{ path: "src/a.ts" }, { path: file, note: "${reason}" }],
}
const t: Review = { status: verdict.status, changes: [] }

const responses = {
  agent1: call_prompt(),
  agent2: prompt "hello" returns { hello: string },
  report: ci_report(),
}
```

| Aspect | Rule |
|---|---|
| Positions | A `const` right-hand side and a `return` value accept any literal. A call argument and a `send` payload accept **data literals only** (no calls or prompts anywhere inside) — a producing field there is `E_PARSE` (`bind the call to a const first`). A literal is not allowed in a `${…}`, `if`, or `match` subject. |
| Data field values | A string literal (with `${…}`, and `\"` decoded to `"` as in any [single-line string](grammar.md#lexical-rules)), a number, `true` / `false`, a bare identifier, a dotted field reference (`r.a.b`), a nested record / array literal, or an `<optional path> ?? <default>` coalesce at any nesting depth (`{ o: f.owner ?? "-" }`, `[r.owner ?? "-"]`) — see [Optional values](#optional-values). A dotted field reference keeps the field's JSON type, so `{ ok: c.ok, n: c.n }` copies a `boolean` field as `true` and a `number` field as `3`, not as the text `"true"` or `"3"`. A bare identifier bound to a `number` or `boolean` (a parameter, a `for` / comprehension / `fold` element, a [typed def](#def-return-types) call, a `match`, a `??` result, an annotated literal such as `const n: number = 3`, or a `const` copied from one) keeps its type the same way, so `{ n: n }` is `{"n":3}`. An unannotated `const n = 3` binds the string `"3"`. A `string` holding `"3"` stays the string `"3"`. The same holds in an array literal, a comprehension (`[v for v in nums]`), and a `??` coalesce. |
| Producing field values | In a `const` / `return` literal a field may also be a def / script call, an inline script, an inline or named `prompt` (with or without `returns`), or a `match`. A call field may be made `async` (`{ a: async f() }`) at any nesting depth to fan out concurrently (see Runtime below); the field's static type is the callee's return type, exactly as the sync call. `async` on anything that is not a call is `E_PARSE` (`async must be followed by a call in a record literal field, e.g. { a: async f() }`). A `prompt … returns T` in a field satisfies the capture rule. |
| Type of a literal | Without an expected type a literal gets its own anonymous type, and a plain string literal keeps its string-literal type (`"approve"`), so an unannotated `const r = { status: "approve" }` still fills an enum through `const r2: Review = r`. `"${x}"` is `string` and cannot fill an enum. An unannotated `[]`, or an array whose elements share no common type (`["a", 1]`), is `E_VALIDATE`. |
| Annotated const | `const name: type_expr = value` checks the value is **assignable** to the type and gives the binding that type — over any value, not only literals. A value of type `S` is assignable to `T` when: `S` is the same scalar; a string literal fills `string` or an enum that contains it; an enum is a subset of the target enum (or `string`); a record has every required field of `T`, no extra field, and each field assignable; an array's element is assignable, and `[]` fills any array type. A mismatch is `E_VALIDATE` naming the field path (`changes[1].note: expected string, got number`); a string value for a record type reads `"r" is Review, got string; text becomes a record only through a prompt or script that declares returns Review`. |
| `catch` / `recover` | Not allowed on a literal step (`E_PARSE`: bind the call to its own `const` to handle its failure). |
| Runtime | The value is built field by field in source order, nested literals depth first. A producing field is a [force site](#value-types): its output handle is read in full, and a record never holds a handle. An `async` field instead starts in source order (each is its own child step in the run tree, labelled with its field path) while plain fields stay sequential; the literal joins every field before it is built, with no cancellation when one fails. At most [`run.max_async`](configuration.md#concurrency-cap-for-async-branches) `async` fields run at once. If a field fails, the step fails with the error of the **first failing field in source order** (not the first to finish), its field path prefixed (`responses.agent2: …`); a failing plain field also stops the remaining fields. The finished value is stored canonical in the record scope and widens to canonical JSON wherever a string is expected. |

There is no field assignment, spread, or arithmetic — a literal is a value. To change a field, write a new literal.

## Optional values
{: #optional-values}

`T?` is a **static type** that flows through the program. An optional value comes from an optional field (`r.user.name`) or from array indexing (`xs[i]`, always `T?`). See [Dot notation](#prompt-agent-interaction). An optional value can be stored in a `const` or returned from a `def … : T?` as-is; every other use reads it to a definite `T` with `<optional expr> ?? <default>`. There is no `.?` operator, no null, no narrowing, no `exists`, and no implicit `""`.

```jaiph
type User = { name: string? }
type R = { title: string, user: User?, verdict: "pass" | "fail"?, tags: [string]?, meta: { owner: string }? }

script load = '''
  printf '%s' '{"title":"t"}'
'''
returns R

def pick_name(r: R): string? {
  return r.user.name                 # optional chain → string?; allowed because the return type is optional
}

export def main() {
  const r = load()
  const name = r.user.name           # const carries string?
  log "hello ${name ?? "Josh"}"
  const n = pick_name(r)             # string?
  log "picked ${n ?? "none"}"
  if r.verdict ?? "pass" == "fail" {
    log "failed"
  }
  for t in r.tags ?? [] {
    log "tag ${t}"
  }
  # m has the definite type { owner: string }
  const m = r.meta ?? { owner: "nobody" }
  log "owner ${m.owner}"
  # an optional field of a record literal is passed as is (absent omits the key)
  const copy = { title: r.title, user: r.user }
  log "${copy}"
  log "${r}"                         # whole record: absent fields omitted, no ?? needed
}
```

| Aspect | Rule |
|---|---|
| Optional as-is | An optional value flows unchanged through a `const`, a `def … : T?` return, and an optional field of a record literal (`{ user: r.user }`). Optionality propagates through field paths with **map semantics**: `r.user.name` is `string?` when `user` **or** `name` is optional, and is absent when any segment along the way is absent. |
| Every other use needs `??` | A bare optional is `E_VALIDATE` (`"<path>" is optional; write <path> ?? <default>`) in `${…}`, an `if` / `match` subject, a `for` source, a call argument, `send`, a `return` in a def **without** `?`, `stdin`, and a required record-literal field. |
| `?? <default>` type | `<optional expr> ?? <default>` has the **definite** type `T` — the source's declared type, not the default's. `r.verdict ?? "pass"` keeps the enum type; `r.meta ?? { … }` is a record. A `??` whose left side is already definite is `E_VALIDATE` at the `??` column (`"<path>" is never missing; remove ?? and its default`). |
| Defaults | A literal (`""`, `"pass"`, a number such as `0` or `-1`, `true` / `false`, `[]`, `[ … ]`, `{ … }`) or a bare name of a definite binding. A call, prompt, inline script, nested `??`, or parenthesised form is `E_PARSE` (`?? default must be a literal or a name`). The default must be assignable to `T` (an enum default must be a member, `[]` fits any array, a record literal has exactly the declared fields); a mismatch uses the usual assignability message prefixed `default for "<path>": `. Inside a string interpolation the result is only text, so `"${e ?? "none"}"` accepts any default; the check applies wherever the result keeps type `T` (a `const`, a call argument, a record field). |
| Precedence | `??` binds tighter than `==`, `!=`, `=~`, `!~`, so `if r.verdict ?? "pass" == "fail"` means `(r.verdict ?? "pass") == "fail"`. |
| Inside `${…}` | A string-literal default parses — `"hi ${r.name ?? "anon"}"`, `"${name ?? ""}"` — with `\$` escapes and a `}` inside the default string working. The valid `${…}` forms are `${name}`, `${name.field…}`, `${ref(args)}`, and `${<optional expr> ?? <default>}` (single spaces around `??`). |
| Returns | `def f(): T?` is allowed; a `return` in the body may give a `T?` or a `T`. |
| Tooling | The formatter emits `a ?? b` and `): T?` with single spaces and round-trips. `jaiph graph` shows the expression text unchanged. Canonical JSON (`${r}`) still omits absent / null fields and keeps present-empty ones (`{"f":""}`, `{"f":[]}`, `{"f":{}}`). |

For the design rationale — why use-site `??` beats a null value or flow-narrowing — see [Spec: Typed Records](spec-typed-records.md) and the [design doc](https://github.com/jaiphlang/jaiph/blob/main/design/2026-12-05-typed-records.md).

## `send` — channel message

```jaiph
send "Build started" -> alerts
send ${output} -> reports
send build_message(data) -> results
send """
  Build report for ${project}
""" -> alerts
```

| Rule | Behaviour |
|---|---|
| Payload required | `send -> channel` is `E_PARSE`. |
| Allowed payload | Double-quoted string, triple-quoted block, `${ident}` / `${…}`, a call `ref(args)` (with parens). |
| Record / array literal payload | A [data-only literal](#record-literals) `{ … }` / `[ … ]` (no calls or prompts inside); it widens to canonical JSON on the channel. |
| Shell fragment payload | A raw shell fragment (e.g. `send echo "$payload" -> findings`) is a managed shell payload — allowed only on `send`. |
| Bare ref payload | A bare def / script name is `E_VALIDATE`. |
| Combined capture | `name = send …` is `E_PARSE`. |
| Typed channel (`channel findings: Finding`) | The payload must be assignable to the channel's [type](#typed-parameters): a record literal is checked contextually, and a record binding or a typed call keeps its type. A string payload is `E_VALIDATE` (`channel "findings" carries Finding, got string; text becomes a record only through a prompt or script that declares returns Finding`). Each route target's first parameter must accept the payload type — typed with the same type, or untyped (it then receives canonical JSON); a typed first parameter of a different type is `E_VALIDATE`. An untyped channel is unchanged: any payload widens to canonical JSON. |
| Allowed in | Defs. |
| Dispatch | `send` enqueues on the active def context. After that def's steps complete successfully, the runtime drains the queue sequentially and runs each route target. A typed payload is delivered to a typed route target as a record (field access works); the `inbox/` audit copy stays canonical JSON. Sends from nested defs bubble to the nearest ancestor context that declares routes for the channel. See [Inbox & Dispatch](inbox.md). |

## `log` / `logerr` / `logwarn` / `fail`

```jaiph
log "Processing ${message}"
logerr "Error: ${name} not found"
logwarn "Slow response from ${name}"
log status                       # bare identifier — same as log "${status}"
log ${status}                    # bare ref — same as log "${status}"
log 'date +%s'()                 # inline-script form (bare call)
log """
  Build started at ${timestamp}
"""
fail "Missing configuration"
fail ${error_msg}                # bare ref — same as fail "${error_msg}"
```

| Statement | Effect |
|---|---|
| `log` | Writes to the run's stdout stream. Double-quoted messages store backslash sequences literally; use triple-quoted `log """…"""` for multiline text. |
| `logerr` | Writes to stderr. Displayed with `!` marker in the progress tree. |
| `logwarn` | Writes to stderr. Displayed with `⚠` marker in the progress tree. |
| `fail` | Aborts the def with a stderr message and non-zero exit. |

An inline script in `log` / `logerr` / `logwarn` uses the bare-call form (`` log '…'(args) ``); there is no `run` prefix.

## `if` — conditional guard

```jaiph
if status == "ok" {
  log "healthy"
} else {
  logerr "unhealthy: ${status}"
}

if message =~ /ERROR/ {
  logerr "matched error pattern"
}

if r.score < 7 {
  logwarn "low score"
}

if r.ok == true {
  log "passed"
}

if status == "ok" {
  log "healthy"
} else if status == "warn" {
  logwarn "degraded"
} else {
  logerr "unhealthy: ${status}"
}

if (r.kind == "src" || r.kind == "test") && is_ready(r) == true {
  log "ready"
} else if !(r.score < limit(r)) {
  log "good enough"
}
```

A condition is one comparison, `<subject> <op> <operand>`, or several combined with `&&`, `||`, `!( … )`, and parentheses.

| Aspect | Rule |
|---|---|
| Subject | Bare identifier or deep record field access `r.a.b.c` (including `xs.length` and a `?? <default>` coalesce). Comparing an enum-typed field against a literal checks the literal, and comparing a whole record / array is `E_VALIDATE` — see [Dot notation](#prompt-agent-interaction). |
| Call subject | A call to a def or script (local, imported `alias.name`, or nested), with the same argument rules as a call statement: `if is_src(f) == true`. The call's static return type picks the operators, exactly as for a field of that type: `boolean` takes `== true` / `== false` / `!=`, `number` the numeric operators, `string` or an enum the string and regex operators (enum literals are checked). A record or array return is `E_VALIDATE`; bind it to a `const` and compare a field. An untyped call is a string. A `T?` return needs `?? <default>` (`if pick(r) ?? "none" == "a"`). A call returning `number` may also sit on the right of `<` / `<=` / `>` / `>=` (`if r.n < limit(x)`). |
| Combining | `&&` binds tighter than `\|\|`, so `a \|\| b && c` means `a \|\| (b && c)`. Parentheses group to any depth: `if (a == "x" \|\| b == "y") && c(z) == true`. `!` negates a parenthesized group only, as in `if !(a == "x" \|\| b == "y")`. `!` before a bare comparison (`!a == "x"`) is `E_PARSE` with a hint to add parentheses. `!=` is unchanged. `jaiph format` writes one space around `&&` / `\|\|` and none inside parentheses or after `!`. |
| Evaluation | Left to right, with short-circuiting: once the left side of `&&` is false, or the left side of `\|\|` is true, the right side does not run, and neither does any call in it. A call that runs is a step: it appears in the run tree where the `if` is, with its real name (`script is_src`, `def ready`). A failing call fails the `if` the way a failing call statement fails. A call skipped by short-circuit leaves no node. |
| Operators | `==`, `!=` with a double-quoted string, a number, or `true` / `false`; `=~`, `!~` with `/regex/`; `<`, `<=`, `>`, `>=` with a number. Numeric operators compare as JSON numbers (so `1.0 == 1`), and both sides must be statically `number` or it is `E_VALIDATE` (`"r.title" is a string; < compares numbers`). A number operand is a literal (`7`, `0.5`, `-1`); `<` / `<=` / `>` / `>=` also take a `number`-typed name or field path on the right (`if r.a < r.b`), while `==` / `!=` take a number literal only (a bare name stays `E_PARSE`). An optional subject needs `?? <default>`. `??` is allowed only on the left side, so an optional name, field path, or call on the right of `<` / `<=` / `>` / `>=` is `E_VALIDATE`, and the message suggests swapping the sides (write `if maybe_n(x) ?? 0 > r.n`, not `if r.n < maybe_n(x)`). There is no arithmetic (`+ - * /` is `E_PARSE`: `arithmetic is not supported; compute it in a script`) — compute values in a `script`. Mixing an operator with the wrong operand kind is `E_PARSE`. |
| Booleans | `==` and `!=` take `true` or `false` when the subject is statically `boolean` (`if r.ok == true`, `if r.ok != false`). Any other subject is `E_VALIDATE`, and the message names its type (`"r.id" is a string; == true compares booleans`). An optional boolean needs `?? <default>`, e.g. `if r.done ?? false == true`. Comparing a `boolean` subject with a string literal is also `E_VALIDATE` (`"r.ok" is a boolean; compare it with true or false, not a string: r.ok == true`). An untyped (string) subject still compares with string literals. A condition has no truthiness, so a bare `if r.ok {`, `if is_src(f) {`, or `if r.done ?? false {` is `E_PARSE`, alone or inside `&&` / `\|\|`, and the message suggests `== true`. Booleans are always compared explicitly. |
| `else` / `else if` | Optional. `} else {` and each `} else if <cond> {` must be on a single line (the closing `}` of the previous arm and the keyword share the line). An `else if` chain of any depth is sugar that desugars to nested `if`/`else`; each `else if` uses the same condition grammar as `if`. An empty `else if` body, an `else if` without a condition, or an `else if` split onto its own line is `E_PARSE`. |
| Value production | `if` is a statement. For value branching use `match`. |
| Async handles | Resolved before the comparison. |
| Allowed in | Defs. |

## `match` — pattern match

```jaiph
match cmd {
  "" | "check" => "verify"
  "ok" => "all good"
  /err/ => "something went wrong"
  _ => "unknown"
}
```

| Aspect | Rule |
|---|---|
| Subject | Bare identifier or deep record field access `r.a.b.c`. `$var` / `${var}` is `E_PARSE`. On an enum-typed field every string arm must be one of the enum's values; matching a whole record / array is `E_VALIDATE` — see [Dot notation](#prompt-agent-interaction). |
| Patterns | String literal (exact equality), `/regex/`, `true` / `false`, or `_` (wildcard — exactly one required). `true` / `false` arms need a statically `boolean` subject, and a string arm on a `boolean` subject is `E_VALIDATE` — the same rules as the [`if` booleans](#if-conditional-guard). `mock prompt` arms do not take `true` / `false`. |
| Alternation | `"a" \| "b" \| /^c/ => body` — pipe-separated string literals and/or regexes share one arm, which matches if **any** alternand matches (OR). String and regex alternands may be mixed. Arm order still decides ties (first matching arm wins). `_` cannot participate (`_ \| "x"` / `"x" \| _` are `E_PARSE`); a trailing `\|` before `=>` is `E_PARSE`. |
| Arm delimiter | Two forms, with different delimiters. In the multiline block form (`match x { … }` spread over its own lines) arms are one per line, or `;` to place several on one line, and commas are `E_PARSE`. In the compact one-line form (`const x = match s { "a" => "b", _ => "c" }`) arms are comma-separated, and `;` or a newline is `E_PARSE`. Only a comma outside a call's parentheses separates arms, so a comma inside a call's arguments (`f(x, y)`) stays in one arm. An unbalanced `(` is `E_PARSE` at the arm body's column. |
| Arm bodies | Exactly one of: string literal, triple-quoted block, bare in-scope identifier, dotted field (`result.field`), `${…}`, a call `ref(…)` / `alias.ref(…)`, or `fail "…"`. The same forms apply in `mock prompt { … }` blocks. |
| Call arm | A `call` arm is validated like any other call site. The compiler resolves its callee and checks arity, so an unknown def/script or a wrong argument count is `E_VALIDATE` at compile time rather than a run-time failure. Its arguments follow the same byte-exact rules as a call anywhere else. |
| Disallowed in arms | Any other body is `E_PARSE` at the body's column: `return` (use `return match … { … }` outside), inline scripts, `verb args` other than `fail "…"`, `$var`, and trailing text after a string. An unknown bare identifier is `E_VALIDATE: unknown identifier "…" in match arm body; declare it with "const", use a capture, or add a parameter`. See the table below. |
| Expression form | Usable with `const x = match …` or `return match …`. |
| Value type | The type the arms share; `fail` arms don't count. If every arm is a string, the match is a string. If any arm is a record, array, number, or boolean (a typed call, a name, or a field path), every arm must fit one type `T`, and the match is `T`. Its value is the matching arm's typed value, so a typed def can `return match …`, `const r = match …` has fields, and a number arm stays a JSON number. Arms of different record shapes, or a record, number, or boolean mixed with a string, are `E_VALIDATE: match arms have no common type: arm … does not fit the type of arm …`. |

A rejected arm body is `E_PARSE` at the line and column where the body starts:

| Body | Message |
|---|---|
| `return …` | `match arm body must not start with "return"; …` |
| inline script (`'…'(`, `lang'…'(`, `'''`, backticks) | `inline scripts are not allowed in match arm bodies; …` |
| `ident words…` | `unknown match arm verb "ident"; allowed: fail "...", ref(...).` (`error` adds `did you mean "fail"?`) |
| anything else (`$x`, `"a" extra`, `fail x`) | `invalid match arm body: <body>; expected a string, """ block, identifier, ${…}, ref(...), or fail "..."` |

When a `const x = match …` step contains arms with calls, the progress tree surfaces the called targets as child steps of the `const` row.

## `for` — iterate the elements of an array
{: #for-iterate-the-elements-of-an-array}
{: #for-iterate-lines-of-a-string}

```jaiph
const r = prompt "Review it" returns Review
for c in r.changes {        # iterate an array field element by element
  log "${c.path}: ${c.note}"
}

const paths = ["docs/a.md", "docs/b.md"]
for path in paths {
  log "${path}"
}
```

`for <iter> in <source> { … }` iterates the elements of an array. A string is
always a string, so `for` does **not** split text into lines on its own. To loop
over the lines of a command's output, split it with
[`.lines()`](#prompt-agent-interaction):

```jaiph
script list_docs = '''
  ls docs/*.md
'''

export def main() {
  const out = list_docs()
  for path in out.lines() {
    log "${path}"
  }
}
```

When the producer can print structured data, declare the shape and iterate the
typed array instead:

```jaiph
type DocList = { items: [string] }

script list_docs = '''
  python3 -c "import glob, json; print(json.dumps({'items': sorted(glob.glob('docs/*.md'))}))"
'''
returns DocList

export def main() {
  const list = list_docs()
  for path in list.items {
    log "${path}"
  }
}
```

| Aspect | Rule |
|---|---|
| Array source | `<source>` must be statically an array (`[T]`) — a record field (`r.changes`), a `const` bound to an array literal or a typed result, a typed parameter, a split string (`out.lines()`, `s.split(",")`), or a typed `Handle<[T]>`. The loop binds each element in order. The source is a bare identifier or a dotted field reference (deep access allowed), and the reference may include `.lines()` or `.split(sep)`. |
| Element type | The iterator has the element's static type: a record element is a record binding (its field access is checked statically in the body); a scalar or enum element reads as its text, and an enum element keeps its enum type for `if` / `match` literal checks; an array-of-array element is an array binding a nested `for` can iterate. |
| Empty array | Runs zero iterations. |
| String source | `E_VALIDATE` (`for iterates arrays only; "<name>" is a string. Loop over its lines with for x in <name>.lines(), or have the producing script or prompt declare returns { items: [string] } and iterate that`), reported at the source token. Untyped parameters, untyped call captures, `const` strings, `${…}` strings, and module-level string consts all count as strings. A [module-level array literal const](#module-level-const) is an array. |
| Not iterable | `for` over a whole record is `E_VALIDATE` (`"r" is a record; iterate one of its array fields`); `for` over an optional array field is `E_VALIDATE` (`"<source>" is optional; write <source> ?? <default>`) — iterate `source ?? []`. An unknown name is `E_VALIDATE`. |
| Indexing vs `for` | `for` binds every element in order; to reach a single element by position, index it (`r.list[0] ?? "none"`), and for the element count use `xs.length` — see [Dot notation](#prompt-agent-interaction). To iterate an indexed element, bind it to a `const` first. `${r.list}` reads the whole array as canonical JSON. |
| Async handles | A typed `Handle<[T]>` source is resolved first, then iterated. A bare untyped (string) handle is a string, so iterating it is `E_VALIDATE`. |
| Iterator name | Block-scoped to the loop body. After the loop it is out of scope, so naming it is `E_VALIDATE`. An iterator name that reuses a visible name is `E_VALIDATE` ([No shadowing](#no-shadowing)). |
| Allowed in | Defs. |

## Comprehensions — map an array to a new array
{: #comprehensions}

A list comprehension is the value-producing form of `for`: it maps an array to a
new array, with an optional filter. The block `for` stays the form for side
effects — use a comprehension to **build a list**, not a `for` that appends.

```jaiph
export def main(r) {
  # Map a field; one producing step per element, in order; concurrent with async.
  const names = [f.name for f in r.files]
  const reviews = [review(f) for f in r.files]
  const fast = [async review(f) for f in r.files]
  # A record element, a coalesced optional element, and an `if` filter.
  const rows = [{ path: f.path, kind: f.kind } for f in r.files]
  const owners = [f.owner ?? "-" for f in r.files]
  # Build rows from optional fields: `??` fills in a definite value per row.
  const table = [{ path: f.path, owner: f.owner ?? "-" } for f in r.files]
  const src = [f.path for f in r.files if f.kind == "src"]
  return names
}
```

The grammar is `[ <element> for <name> in <source> [ if <condition> ] ]`, where `<condition>` is the [`if` condition](#if-conditional-guard).
The loop variable is scoped to the comprehension, and a comprehension is allowed
wherever an array literal is: `const`, `return`, call arguments, record-literal
fields, and `send`. In a call argument or `send` payload the element is data only
(a field path, literal, or nested data literal), the same restriction a plain
array literal has there; in a `const` / `return` / record-literal field it may be
a call, a prompt, or `async` plus a call or prompt.

| Aspect | Rule |
|---|---|
| Result type | `[T]`, where `T` is the element's static type. An array cannot hold an absent value, so a `T?` element (an optional field or an index) is `E_VALIDATE` unless coalesced: `[f.owner ?? "-" for f in xs]`. With an annotation (`const xs: [Item] = […]`) the result is checked like an array literal. |
| Source | Must be an array, exactly like a block [`for`](#for-iterate-the-elements-of-an-array). An optional array source needs `?? []`. |
| Element | Anything a record-literal field can hold: a field path, a `??` coalesce, a literal, a record or array literal, a string with interpolation, a call, or `async` plus a call / prompt. |
| Filter | Reuses the [`if` condition](#if-conditional-guard) exactly — string / number / `true` / `false` `==` `!=`, regex `=~` `!~`, and numeric `<` `<=` `>` `>=` (`[i.note for i in r.issues if i.severity >= 3]`, `[x.id for x in xs if x.ok == true]`) — with the loop variable in scope. The loop variable is in scope in every part of a combined filter, including call arguments: `[f.path for f in r.files if is_src(f) == true && f.size > 0]`. A filter without a call runs before its element starts, and a filtered-out element runs no step. A filter that calls a def or script runs inside the element's `[i]` node, so its calls are that node's children. A filtered-out element then keeps its `[i]` node, holding only the filter's calls. A failing filter call fails the comprehension at that element. |
| Sequential | Without `async`, elements run in input order. Each kept element is its own node in the run tree labelled with its index (`[0]`, `[1]`, …); the element's call / prompt runs as that node's only child and **keeps its real name** (`[0]` → `script review`), so names and the index both survive in the progress tree, `run_summary.jsonl` (the `[i]` node carries an `index`), OTEL spans, and serve run trees. A filtered-out index runs no node, unless the filter calls a def or script (see Filter). An empty source gives `[]`. |
| Per-element `async` | `[async f(x) for x in xs]` follows the join rules of [async record-literal fields](#record-literals): every branch starts in input order, the comprehension waits for all of them (no cancellation), results stay in input order, and a failure reports the first failing element by index. Each element still gets its own `[i]` node with the named call as its child. A filter without a call runs before an element starts; a filter with a call runs first inside the element's branch. `catch` / `recover` on the step is disallowed, as for literals. |
| Concurrency | At most [`run.max_async`](configuration.md#concurrency-cap-for-async-branches) branches run at once. |
| Allowed in | `const`, `return`, call arguments, record-literal fields, `send`. |

## fold — carry state across an array
{: #fold}

Every binding in Jaiph is immutable, and `fold` keeps it that way while filling the
one gap a comprehension cannot: a loop where each round needs the previous round's
result — a rolling summary, a draft refined document by document, a plan updated
after each step. A comprehension can't express it, because its elements are
independent; a `script` can carry state but cannot call prompts. A postfix `fold`
runs the array one element at a time, threading an accumulator from round to round.

```jaiph
const summary = r.chunks fold (acc: string = "", chunk) {
  const s = prompt "Summary so far: ${acc}. Extend it with: ${chunk}"
  return "${acc}\n${s}"
}

const plan = r.steps fold (acc: Plan = { done: [], notes: "" }, step) {
  const r2 = apply_step(acc, step)
  return r2
}
```

The grammar is `SOURCE fold (ACC: T = INIT, X) { body }`. The accumulator comes
first, and both its type annotation `: T` and starting value `= INIT` are required
(`E_PARSE: fold needs a typed accumulator with a starting value: fold (acc: T = init, x)`).
In each round `ACC` (type `T`) and `X` (the element type) are fresh immutable
bindings: `ACC` holds `INIT` in the first round, then the previous round's returned
value; neither is visible after the fold. Nothing is ever reassigned.

**`return` in a fold body returns the next accumulator**, not from the enclosing
def — the one place `return` means something different from a [def body](#return-managed-return-value). `return acc` keeps the value unchanged. Its value must be assignable to
`T`, and every path through the body must `return` (`E_VALIDATE` otherwise, like a
typed def). The fold's value has type `T`: the last returned accumulator, or `INIT`
for an empty source.

| Aspect | Rule |
|---|---|
| Source | Must be an array, exactly like a block [`for`](#for-iterate-the-elements-of-an-array) / comprehension — a name, field path, or index. An optional array source needs `?? []`. |
| Accumulator type `T` | Any type expression or named type, and **not** optional: `T?` is `E_VALIDATE` (use a definite type with a definite starting value). |
| Starting value `INIT` | The same forms as a [`??` default](#optional-values): a string / number / boolean literal, a record or array literal, or a bare name. Must be assignable to `T`. |
| Body | A def-like body; `return` yields the next accumulator (above). `catch` / `recover` on steps **inside** the body work as usual. |
| Sequential | Rounds run strictly in input order. Each round is its own node in the run tree labelled with its index (`[0]`, `[1]`, …), and the body's steps run as that node's children **keeping their real names** (`script up`, `def add`, `prompt …`). The `[i]` node carries an `index` in `run_summary.jsonl`, so names and the round both survive in the progress tree, journal, OTEL spans, and serve run trees. `async` anywhere in the body is `E_VALIDATE`. |
| Failure | A failing step fails the fold, and later rounds do not run; the failure names the failing step (`✗ script boom` under `[1]`). `catch` / `recover` on the fold **itself** is `E_PARSE` (`catch / recover cannot attach to a fold; bind its inputs first or catch inside the body`), like a [record literal](#record-literals). |
| Nested | A fold may nest; an inner fold's `return` belongs to the inner body, and the inner body can read the outer `acc` and `x`. |
| Not included | No early exit (`break acc`) and no postfix `map` / `filter` — [comprehensions](#comprehensions) cover those. |
| Allowed in | `const`, `return`. |

## String interpolation

**Global three-form rule:** Every Jaiph string position — `config`, `log`, `logerr`, `logwarn`, `fail`, `prompt`, `const`, `return`, `send`, and any other orchestration string — accepts three equivalent forms for a single variable reference:

| Author writes | Stored / AST form | Resolves at runtime |
|---|---|---|
| `model` (bare identifier) | `${model}` | yes |
| `"${model}"` (quoted) | `${model}` (string content) | yes |
| `${model}` (bare ref) | `${model}` | yes |
| `"prefix-${model}"` (quoted with prefix) | literal with embedded ref | yes |
| `${model.field}` (bare dotted ref) | `${model.field}` | yes |

No string-RHS site accepts two of these but rejects the third.

**Strict rule:** every `${` in an orchestration string must begin a valid interpolation (one of the three forms below) with no whitespace inside the braces, otherwise it is `E_PARSE`. `\$` is the escape for a literal `$`. For the covered positions (and that script bodies keep their own bash `$var` / `${arr[0]}` syntax), see [Grammar — String interpolation](grammar.md#string-interpolation).

| Form | Status | Where |
|---|---|---|
| `${ident}` | Primary | All orchestration strings. |
| `${var.field}` | Typed-prompt field access | All orchestration strings. |
| `${ref(args)}` | Inline capture — executes and inlines stdout / return value. | All orchestration strings. |
| `\$` | Escape — writes a literal `$`, consumed at runtime. `"\${HOME}"` is the text `${HOME}`, `"cost \$5"` is `cost $5`, `"\$(date)"` is `$(date)`. | All orchestration strings. |
| any other `${…}` | `E_PARSE` — `invalid interpolation "${…}"; write \${ for a literal ${`, reported at the `${` column. Covers whitespace inside the braces (`${ x }`), an operator or shell expansion (`${var:-x}`, `${var%%x}`, `${#var}`), an empty `${}`, a trailing dot (`${r.}`), a missing `}`, and a space before `[`. | — |
| `${xs[i] ?? "d"}`, `${xs.length}`, `${xs.join(", ")}` | Array indexing / length / join inside a string. Indexing is optional, so it needs `?? <default>`; `.length` is a definite `number`; `.join(sep)` is a definite `string` (`string?` on an optional array). A string can be split first, e.g. `${out.lines().length}`. Owned by [Dot notation](#prompt-agent-interaction). | All orchestration strings. |
| `${[f.path for f in r.files].join(", ")}`, `${[…].length}`, `${[…]}` | A [comprehension](#comprehensions) as the base of the interpolation, optionally followed by `.join(sep)` or `.length`; a bare comprehension prints canonical JSON like any array. The brackets and quotes inside `${…}` are part of the reference, so a quoted `join` separator (`", "`) does not end the string. The comprehension is type-checked exactly as a bracket comprehension. | All orchestration strings. |
| `$ident`, `$1`, `$2`, … (no braces) | `E_PARSE` — `cannot use bare interpolation; use ${ident} instead of $ident, or \$ for a literal $`. Positional `$1`, `$2`, … are valid only in `script` bodies. | — |
| `$(…)` | `E_PARSE` command substitution — use a `script`, or `\$` for a literal `$`. | — |

If an inline capture fails, the enclosing step fails. Nested inline captures (`${foo(${bar()})}`) are `E_PARSE` — extract the inner call to a `const`.

String positions interpolate the raw value; the runtime decodes `\$` to `$` after resolving references, so an escaped `${` is never resolved.

## Subprocess environment

Managed script steps (a call to a named script, `import script`, inline scripts) and def inline-shell lines run in a **sterile** environment: a subprocess receives only process mechanics, the `JAIPH_*` script-runtime contract keys, and the host keys named in its own declaration's `use` clause (and only when the operator granted each with `--env`). A def in the call tree neither grants nor denies keys — only each script's own declaration counts — and an inline-shell line has no declaration, so it can carry no `use`. This contract is spawn-env only: a `cursor` or `claude` prompt that can run tools is the same user as `jaiph` and is not confined to that child `env`. The full base set, the reserved names that stay with the runner, and the `E_ENV_*` codes are in [Environment variables — Script subprocess environment](env-vars.md#script-env); see also [Pass a host key to a script](script-env.md) and [Why Jaiph](why-jaiph.md).

Module `const` values are **not** automatically exported into script environments. Pass them as positional arguments (`$1`, `$2`, …), read Jaiph-provided variables, or bind one by name in an [`env` clause](#the-env-clause).

### The `env` clause
{: #the-env-clause}

`env { … }` is a second spelling of the `use` clause. It is allowed on a script, an `import script`, or a named prompt, at module level or nested in a def. `use KEY …` keeps its meaning, so a file that says `use` still compiles. The syntax and the parse errors are in [Grammar — The `env` clause](grammar.md#the-env-clause).

Each entry in the block names one variable in the child process. A bare `KEY` passes a granted host key through unchanged. A binding `NAME: value` sets `NAME` to a value that Jaiph computes when it spawns that child.

```jaiph
const db = { name: "app", host: "localhost" }

script connect env {
  DATABASE_URL: host.DB_URL
} = 'psql "$DATABASE_URL"'

script from_const env {
  PGHOST: db.host
  PGDATABASE: db.name
  DATABASE_URL: "postgres://${db.host}/${db.name}"
} = 'psql "$DATABASE_URL"'

prompt work(task) env {
  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_WORK}"
} = """
  ${task}
"""
```

| Entry | Meaning |
|---|---|
| `KEY` | The child sees `KEY`, and `--env KEY` grants it. This is the same as `use KEY`. |
| `NAME: host.KEY` | The child sees `NAME`, set to the grant value of `KEY`. The run must still grant `--env KEY`, but the child does not see `KEY` unless the block also lists a bare `KEY`. |
| `NAME: "…${host.KEY}…"` | The same grant read inside a string. `DATABASE_URL: "postgres://${host.USER}:${host.PASSWORD}@${host.HOST}/${host.DB}"` sets only `DATABASE_URL`, and the child does not see the four source keys. |
| `NAME: db.host`, `NAME: "${db.host}"` | A const path. No grant is needed, and the value is not read from the host environment. |

`host` is not a const. It means "the `--env` grant" only inside an `env` binding. In any other position, `host.USER` or `${host.USER}` is an ordinary name, which is usually unknown, so a `log "${host.USER}"` does not read a grant. There is no fallback to the host environment and no default value.

A const path is resolved like a name in the same position. It may name any of the following:

- a module `const` declared above the clause, or a field of one (`db.host`)
- a `const` in the enclosing def, declared before the nested `script` or `prompt`
- the builtin [`module` record](#the-module-record) (`module.name`, `module.version`, `module.description`)

The following are `E_VALIDATE`:

- a def parameter or a local
- an unknown name or field
- a const declared after the clause
- `lib.name` from an imported module, because a const is not imported
- a record, an array, or an absent optional value (`env value must be a string, number, or boolean`)

A number or boolean becomes its canonical text, e.g. `3` or `true`. The result goes only into that child's environment and is not a Jaiph value that a def can read.

On a named prompt, Jaiph applies the clause last, over the scrubbed agent environment. A binding such as `ANTHROPIC_API_KEY: host.ANTHROPIC_API_KEY_WORK` therefore replaces that one prompt's automatic credential, so two prompts can use two accounts. A prompt with no clause keeps the host `ANTHROPIC_API_KEY`. The grant and pre-flight rules (`E_ENV_MISSING`) are in [Environment variables — Script subprocess environment](env-vars.md#script-env).

## Step output contract

| Step | Status | Capture value | Logs |
|---|---|---|---|
| Call (def) | def exit code | explicit `return` value | def artifacts |
| Call (script, named) | script exit code | trimmed stdout, or a [record](#script) with `returns T` | script `.out` / `.err` |
| `` '…'() `` (inline) | script exit code | trimmed stdout | script `.out` / `.err` |
| `prompt` | prompt exit code | final assistant answer | transcript artifacts |
| `log` / `logerr` / `logwarn` | always 0 | empty | event stream + stdout/stderr |
| `fail` | non-zero (abort) | empty | stderr |
| `async` call | aggregated | `Handle<T>` resolving on read | async step artifacts |
| `const` | same as RHS step | empty (binds local) | n/a |

## Recursion limit

The runtime enforces a hard recursion depth limit of `256` (`MAX_RECURSION_DEPTH` in `src/runtime/kernel/runtime-arg-parser.ts`). Exceeding the limit produces a runtime error. The depth counts the active chain of managed calls, which is the nested calls to defs plus the current script leaf when one is running. A script runs as a subprocess and cannot call back into the runtime, so it adds at most one level and never recurses on its own. There is no environment variable override.

## Related

- [Grammar](grammar.md) — formal EBNF, lexical rules, validation catalog.
- [Configuration](configuration.md) — config keys consumed at runtime.
- [Inbox & Dispatch](inbox.md) — `send` queueing and route execution semantics.
- [Run work concurrently](async.md) — operator recipe for `async`.
- [Spec — Async Handles](spec-async-handles.md) — handle resolution and join semantics.
- [Pass a host key to a script](script-env.md) — `use` + `--env` recipe.
- [Environment variables](env-vars.md) — variables visible to defs and scripts.
