---
title: Grammar
permalink: /reference/grammar
diataxis: reference
redirect_from:
  - /grammar
  - /grammar.md
---

# Grammar

This page is the authoritative syntactic reference for Jaiph: lexical rules, statement shapes, EBNF, and the validator's error catalog. For step semantics see [Language](language.md). For the system around the grammar see [Architecture](architecture.md).

**Scope.** This page covers normal modules (`.jh`) and test modules (`*.test.jh`). A module is a plain text file. At the top level it holds imports, config blocks, channels, top-level `const` values, defs, and scripts, and a test module may also hold `test` blocks. The sections below describe the syntax of each construct, the rules the validator enforces, and the error codes it reports. For how these files are parsed, validated, and run, see [Architecture](architecture.md).

## Lexical rules

| Element | Rule |
|---|---|
| Identifier | `[A-Za-z_][A-Za-z0-9_]*`. |
| Reserved keyword | The words `async`, `catch`, `channel`, `config`, `const`, `def`, `else`, `export`, `fail`, `false`, `for`, `if`, `import`, `in`, `log`, `logerr`, `logwarn`, `match`, `module`, `not`, `prompt`, `return`, `returns`, `script`, `send`, `stdin`, `true`, and `use`. A reserved word cannot be a `def` parameter name or a top-level name in the unified namespace (`E_PARSE`). `module` is the builtin module record and is reserved at every binding site (param, `const`, `def`, `script`, `prompt`, `channel`, import alias — top-level or nested); see [Language — The `module` record](language.md#the-module-record). `env` is the keyword of the [`env` clause](#the-env-clause). It cannot name a `script`, `prompt`, `def`, `const`, `channel`, or import alias, top-level or nested (`E_PARSE`), but it may still be a `def` parameter name. `not` is reserved but has no syntax yet. `run` is **not** reserved — it is an ordinary identifier, so `run()` calls a symbol named `run`. |
| Reference | `IDENT` (local) or `IDENT.IDENT` (module-qualified). |
| Comment | A `#` runs to the end of the line. It opens a comment at the start of a line, or after whitespace following a complete statement or a block-opening `{` — anywhere outside a string, a `"""` block, or a script body (where `#` is literal text). `jaiph format` keeps a trailing comment, normalised to two spaces before the `#`. The same trailing `#` comment is allowed after a single-line `log` / `logerr` / `logwarn` / `fail` / `return` string (see the [validation catalog](#validation-catalog)). |
| Blank line | Preserved between steps inside def bodies (as `blank_line` trivia). `jaiph format` collapses multiple consecutive body blanks to one and trims trailing blanks before `}`. Top-level blank lines are not preserved — the formatter emits one blank line between emitted sections. |
| Shebang | A `#!` first line of the file is ignored by the parser. |
| Number literal (`NUMBER`) | An integer or decimal, optionally negative: `7`, `0.5`, `-1`, `-0.5`. The `-` must touch the first digit. A `-` right after a name (other than `return`), a number, `)` or `]` (as in `a-1`) is an operator, not a sign, so arithmetic in a condition still reports `E_PARSE`. The same `NUMBER` is accepted in every number position: an `if` operand, a `??` default, a parameter default, a `const` value, a typed def's `return`, and a test step. |
| Single-line string | Double-quoted `"…"`. Single-quoted strings are `E_PARSE`. Two escapes: `\"` includes a quote without ending the string, and `\$` writes a literal `$` (so `\${HOME}` is the text `${HOME}` and `\$5` is `$5`). Every other backslash stays as written, so `\n`, `\t`, and `\\` are **not** decoded. Use a `"""…"""` block for multi-line text. Config values, match patterns, and test-DSL strings used to decode `\n`, `\t`, and `\\`; those sequences are `E_PARSE` there for one release, so an old file fails loudly instead of changing meaning. |
| Multiline string | Triple-quoted `"""…"""`. The opening `"""` must end the line; the closing `"""` must be on its own line. |
| Script body (single-line) | Single quotes `'…'`, with an optional interpreter tag directly before the opening quote (`python3'…'`). No escapes: the first `'` closes. A body that needs `'` must use a fenced block. Jaiph `${identifier}` / `${identifier.field}` interpolation is `E_PARSE`; bash parameter expansion (for example `${var:-default}`) passes through. One-line backticks are `E_PARSE`. |
| Script body (fenced) | Triple single quotes `'''`…`'''`, with an optional interpreter tag directly before the opening quotes (`<tag>'''`). The opening `'''` must end the line; a tag after it (`'''python3`) is `E_PARSE`. `${…}` passes through to the shell. Triple backticks are `E_PARSE`. The closer is any trimmed line that starts with `'''` (no tagged closer). |
| Required parentheses | All call sites require parentheses, including zero-argument calls (`setup()`). A name with no `()` is not a call: on a statement line it is `E_PARSE`, and in a value position it is a string reference. |

## File structure

```ebnf
file = { top_level } ;

top_level = config_block
          | import_stmt
          | import_script_stmt
          | channel_decl
          | env_decl
          | script_decl
          | type_decl
          | def_decl ;
```

`env_decl` is written `const` in source; the parser stores it under `envDecls` / module constants. Test modules may also contain `test` blocks — see [Write & run tests](testing.md).

### Top-level ordering

| Construct | Formatter behaviour |
|---|---|
| `import`, `config`, `channel` | Hoisted to the top, in that order, preserving relative source order within each group. Comments immediately before a hoisted construct move with it. |
| `const`, `script`, `def`, `test` | Keep their original relative source order. Comments before non-hoisted definitions stay in place. |

### Top-level `const`

```ebnf
env_decl  = "const" IDENT "=" env_value | "const" IDENT [ ":" type_expr ] "=" ( record_lit | array_lit ) ;  (* literal: data only *)
env_value = double_quoted_string | triple_quoted_block | bare_value ;
```

Values: double-quoted string (single-line; multi-line double-quoted is `E_PARSE`), triple-quoted multiline, a bare token (e.g. `const N = 42` stores the string `"42"`), or a data-only record / array literal, optionally annotated (see [Language — Module-level `const`](language.md#module-level-const)). The name must be followed by exactly one `=`, so another operator there, such as `==` in `const x == y`, is `E_PARSE` (`invalid declaration — expected: const NAME = VALUE`) at the operator's column. Top-level `local` is `E_PARSE` — use `const`. Top-level `const` shares the unified per-module namespace with channels, defs, scripts, and script-import aliases.

## Imports and exports

```ebnf
import_stmt        = "import" string "as" IDENT ;
import_script_stmt = "import" "script" string "as" IDENT [ use_clause | env_clause ] [ returns_clause ] ;
use_clause         = "use" ENV_KEY { ENV_KEY } ;
env_clause         = "env" "{" env_entry { sep env_entry } [ sep ] "}" ;
env_entry          = ENV_KEY | ENV_KEY ":" env_binding ;
env_binding        = double_quoted_string | IDENT { "." IDENT } ;  (* host.KEY or a const path; a string interpolates only ${host.KEY} / ${name.field} *)
sep                = "," | newline ;
ENV_KEY            = IDENT ;
```

| Aspect | Rule |
|---|---|
| Module import path | Quoted string. `.jh` extension auto-appended when omitted. Relative resolution against the importing file's directory. |
| Library fallback | When relative resolution finds no file and the path contains `/`, the path is split as `<lib-name>/<sub-path>` and resolved to `<workspace>/.jaiph/libs/<lib-name>/<sub-path>.jh`. |
| Script import path | Quoted string. Relative-only (no library fallback). The path refers to a raw script file (no `.jh` appended). |
| Empty path | An empty `""` path in `import` or `import script` is `E_PARSE` (`import path must not be empty`) at the path's column. |
| `use` clause | Optional, after the alias. Requests host env keys for this script's spawns, same clause as on a named `script` declaration — identifiers only (no quotes, no `${…}`; invalid names are `E_ENV_INVALID`, reserved keys `E_ENV_RESERVED`, same set as `--env`). A key reaches the subprocess only when granted with `--env KEY[=VALUE]`. `use` is reserved: it cannot be a script name or alias. The [`env` clause](#the-env-clause) may stand in its place. See [Environment variables](env-vars.md#script-env). |
| Missing target | `E_IMPORT_NOT_FOUND` at compile time. |
| Alias collision | A duplicate module-import alias is `E_VALIDATE`. Script-import aliases (`import script … as name`) join the parse-time unified namespace shared with channels, defs, scripts, and top-level `const`, so a name clash there is `E_PARSE`. See [rule 4](#validation-rules). |
| `export` | Marks a top-level `def` / `script` as public. Same-file code can call any name; across `import`, only names in `mod.exports` are reachable (`E_VALIDATE: "<name>" is not exported from module "<alias>"`). Zero exports means nothing is public. |

## Channels

```ebnf
channel_decl = "channel" IDENT [ ":" type_expr ] [ "->" REF { "," REF } ] ;
```

One channel per line. A `->` route declaration inside a def body is `E_PARSE`. Routes are stored on `ChannelDef`. Route targets must be defs declaring **1 to 3** named parameters (message, channel, sender). Multiple routes drain sequentially. The optional `: type_expr` declares a typed payload (`channel findings: Finding -> analyst`); `type_expr` is the shared [type grammar](#types). For what a typed channel means — `send` assignability and the route-target first-parameter rule — see [Language — `send`](language.md#send-channel-message).

## Config blocks

```ebnf
config_block = "config" "{" { config_line } "}" ;
config_line  = config_key "=" config_value ;
config_value = string | identifier | interp_ref | "true" | "false" | integer ;
interp_ref   = "${" IDENT [ "." IDENT ] "}" ;
```

Allowed keys: `agent.model`, `agent.command`, `agent.backend`, `agent.trusted_workspace`, `agent.cursor_flags`, `agent.claude_flags`, `run.logs_dir`, `run.debug`, `run.recover_limit`, `run.max_async`, `module.name`, `module.version`, and `module.description`. Def-level `config` permits `agent.*` and `run.*` (`runtime.*` / `module.*` are `E_PARSE`). For value forms and per-key meaning see [Configuration](configuration.md#value-syntax); duplicate blocks, unknown keys, and wrong value types are `E_PARSE` (see the [Validation catalog](#validation-catalog)).

## Types

Jaiph has two structurally distinct primitive types:

| Type | Operations |
|---|---|
| `string` | Interpolate (`${…}`), pass as argument, assign to `const`, send to `prompt`. |
| `script` | Invoke with a bare call `name(args)`. Not interpolatable, not assignable to `const` by name, not a valid `prompt` body. |

Crossings (calling a string, `prompt` on a script, `const x = scriptName`, `${scriptName}`) are `E_VALIDATE`; see [Language — Value types](language.md#value-types).

## Definitions

```ebnf
def_decl      = [ "export" ] "def" IDENT "(" [ def_param_list ] ")" [ ":" opt_type ] "{" [ config_block ] { def_step } "}" ;  (* a "?" suffix makes the return type T? *)
script_decl   = [ "export" ] "script" IDENT [ use_clause | env_clause ] "=" script_rhs [ returns_clause ] ;
prompt_decl   = [ "export" ] "prompt" IDENT "(" [ param_list ] ")" [ use_clause | env_clause ] "=" prompt_rhs [ returns_clause ] ;
type_decl     = [ "export" ] "type" TYPE_NAME "=" type_expr ;
prompt_rhs    = double_quoted_string | triple_quoted_block ;
def_param_list = def_param { "," def_param } ;  (* optional / defaulted params follow all required ones *)
def_param     = IDENT [ ":" opt_type ] | IDENT ":" type_expr "=" coalesce_default ;  (* "?" makes it optional; "= default" gives it a default — never both *)
param_list    = prompt_param { "," prompt_param } ;  (* prompt params are text, except a defaulted one that carries a type *)
prompt_param  = IDENT | IDENT ":" type_expr "=" coalesce_default ;
coalesce_default = STRING | NUMBER | "true" | "false" | record_lit | array_lit | IDENT ;  (* same default grammar as a ?? default / fold starting value; IDENT names a module-level const *)
```

Definition parentheses are required even when parameterless (omitting them is `E_PARSE`); `def` parameter names must be unique, non-reserved identifiers (`E_PARSE`); and a def body may open with a `config { … }` block that precedes the first step. A `def` parameter may declare a record type with `: type_expr` (`def apply(r: Review, note)`); an unannotated parameter is `string`, and a typed prompt parameter is `E_PARSE` (prompt bodies are text). A trailing `?` on the type (`name: string?`) makes a parameter optional; optionality is written on the type (`name?` / `name?: T` are `E_PARSE`). A `= default` (`name: string = "world"`) gives a parameter a default, over the same forms as a `??` default; the type is required (`name = "x"` is `E_PARSE`) and must be definite (`name: T? = "x"` is `E_PARSE` — not both). Optional and defaulted parameters must follow all required ones (`E_PARSE`), and a defaulted prompt parameter is the one typed prompt parameter allowed — see [Language — Typed parameters](language.md#typed-parameters). An optional `: type_expr` return annotation sits between `)` and `{`, and may carry a trailing `?` suffix to declare an optional return `: T?` (`def pick(r: R): string?`) — see [Language — `def` return types](language.md#def-return-types) and [Optional values](language.md#optional-values). A `script` (named, `import script`, or nested) may declare the record type its stdout parses into with a `returns_clause` — on the body line or the next line for a one-liner, on the line after the closing `'''` for a fenced body; an inline `'…'(args)` script cannot (`E_PARSE`). See [Language — `script`](language.md#script). `type` is a contextual keyword (not reserved): a declaration only at top level when followed by `TYPE_NAME =`, so `const type = …` and a def parameter named `type` still work. For type resolution, export/import, and recursion, see [Language — Type declarations](language.md#type-declarations). See also the [Validation catalog](#validation-catalog) and [Language — Module surface](language.md#module-surface).

Script RHS:

```ebnf
script_rhs           = oneline_script_body | fenced_script_block ;
oneline_script_body  = [ LANG_TAG ] "'" script_text "'" ;
fenced_script_block  = [ LANG_TAG ] "'''" newline { script_line newline } "'''" ;
LANG_TAG             = ( letter | "_" ) { letter | digit | "_" | "." | "-" } ;  (* no whitespace before the quote *)
```

The optional `use` clause (`script aaa use GITHUB_TOKEN NPM_TOKEN = …`) sits between the name and `=`: one clause, space-separated env key identifiers. It requests host keys for this script's subprocess; each key must also be granted with `--env KEY[=VALUE]` at run time or `jaiph run` / `serve` / `mcp` refuse to start (`E_ENV_MISSING`). Script env is otherwise sterile — see [Environment variables](env-vars.md#script-env). Invalid key names are `E_ENV_INVALID`; reserved keys are `E_ENV_RESERVED` (same set as `--env`). The identical `use` clause is available on a **named prompt definition** (see below); it is not syntax on defs, plain call sites, `prompt` call sites, or anonymous `prompt` steps.

### The `env` clause

`env_clause` is the block spelling of `use_clause`. It is accepted wherever `use` is, which means on a top-level, exported, or nested `script` or `prompt`, and on `import script`. Defs, inline scripts, and anonymous `prompt "…"` steps take neither clause, and a `#!/usr/bin/env jaiph` shebang is a comment, not the clause. The block may continue over later lines while `{` is open, in the same way as a `returns` record. The `=` and the body follow the closing `}`, and an `import script` may put `returns T` on that closing line. `env {}` and `env KEY` without braces are `E_PARSE` (`host keys go in an env block: env { KEY }`), and so is `use { KEY }`, because the flat list is the only `use` spelling. The same child name twice in one block is `E_PARSE`. A reserved key as a bare entry, a child name, or `host.KEY` is `E_ENV_RESERVED` (the same set as `--env`). A binding value that starts with `host` must name exactly one key, so `host`, `host.KEY.MORE`, and `env.KEY` are `E_PARSE`. A binding string interpolates only `${host.KEY}` and a const path, so `${host}`, `${host.KEY:-x}`, and `${env.KEY}` are `E_PARSE`. `jaiph format` keeps a single bare key on the declaration line (`env { KEY }`), writes one entry per line otherwise, and never rewrites a flat `use` list into a block. What a binding means, and which const paths are valid, is in [Language — The `env` clause](language.md#the-env-clause).

### Named prompts

A `prompt_decl` binds a reusable, parameterised prompt in the same unified namespace as `script` / `def` / `const` / channels. The `prompt_rhs` uses the same bodies as a `prompt` step — a double-quoted single line or a `"""…"""` block (no script fence). The optional `use` clause (`prompt analyze(log) use GITHUB_TOKEN = …`) or [`env` clause](#the-env-clause) sits between the parameter list and `=`, with the same grammar as on a script. For invocation, `returns`, `use` injection, and scope, see [Language — Named prompts](language.md#named-prompts).

The interpreter tag maps directly to `#!/usr/bin/env <tag>` (for example `python3'''` becomes `#!/usr/bin/env python3`). Any identifier-like tag is accepted, with no hardcoded allowlist. The tag must touch the quote: `python3 '…'` is `E_PARSE`. The tag works on one-liners too (`node'console.log(1)'`). Combining a tag with a leading `#!` shebang in the body is an error. With neither, the emitter writes `#!/usr/bin/env bash`. The old form with the tag after the opening quotes (`'''python3`) is `E_PARSE` with a message that shows the new spelling.

## Call sites

```ebnf
call_ref      = REF "(" [ call_args ] ")" ;
call_args     = call_arg { "," call_arg } ;
call_arg      = double_quoted_string
              | triple_quoted_block               (* multiline literal; must start on its own line *)
              | IDENT                            (* bare identifier: in-scope variable *)
              | IDENT "." IDENT                  (* typed-prompt field access *)
              | call_ref | inline_script         (* nested call: foo(bar()) *)
              | record_lit | array_lit | comprehension ;   (* data-only literal / comprehension argument *)
inline_script = oneline_script_body "(" [ call_args ] ")"
              | fenced_script_block "(" [ call_args ] ")" ;
```

`call_ref` may span multiple source lines when the opening `(` is not closed on the same line. Each `call_arg` must still be a complete single-line token or a `triple_quoted_block` that opens `"""` as the first non-whitespace character on its own line. A `triple_quoted_block` arg is normalised to an inline double-quoted string by the formatter (intentional — `Arg` nodes do not carry Trivia).

**Hard error contract:** a def-body line whose leading token is a call — an identifier or dotted ref (or an inline-script body) immediately followed by `(` — is a call start. If the matching `)` is never found (e.g. the file ends or the block closes first), the compiler emits `E_PARSE` and the line is **never** silently treated as a def shell step (`sh_line_*`). A leading `run` (`run name(args)`, `return run name()`) is the removed keyword form and is `E_PARSE` (`'run' is not a keyword`). A line that is not a statement is `E_PARSE` (`not a statement; put the command in a script`).

For per-argument rules — bare identifiers, dotted field access, unquoted interpolation, nested calls, arity, and shell redirection — see [Language — Calls](language.md#run-execute-a-def-or-script) and the [Validation catalog](#validation-catalog).

## Def body statements
{: #def-body-statements}

```ebnf
def_step = call_stmt | async_stmt | stdin_connect
              | prompt_stmt | const_decl_step | nested_decl_step | return_stmt
              | fail_stmt | log_stmt | logerr_stmt | logwarn_stmt | send_stmt
              | match_stmt | if_stmt | for_each_stmt | comment_line ;

nested_decl_step = script_decl | def_decl | prompt_decl ;
```

A line that does not match a statement is `E_PARSE` (`not a statement; put the command in a script`).

### Nested declarations
{: #nested-declarations}

A `nested_decl_step` reuses the module-level `script_decl` / `def_decl` / `prompt_decl` surface inside a def body (nested `const` stays a `const_decl_step`), with one restriction: **no `export`** (`E_PARSE`). For scope, name reuse, in-branch declarations, and the per-form runtime behaviour, see [Language — Nested declarations](language.md#nested-declarations).

### Calls

```ebnf
call_stmt      = ( call_ref | inline_script ) [ recovery ] ;
async_stmt     = "async" call_ref [ recovery ] ;
stdin_connect  = "stdin" stdin_producer "->" stdin_stage { "->" stdin_stage } [ recovery ] ;
stdin_producer = stdin_value | call_ref | inline_script ;
stdin_stage    = call_ref | inline_script ;
stdin_value    = double_quoted_string | IDENT | IDENT "." IDENT | interp_ref ;
recovery       = "catch" catch_bindings catch_body
               | "recover" recover_bindings recover_body ;
```

`async` takes no `stdin` and no inline-script target (both `E_PARSE`). A **pipeline** (a call producer, or two or more `->` stages) takes only `catch`, never `recover`. For target rules and capture, `async` resolution, and the `stdin` connect / pipeline form, see [Language — Calls](language.md#run-execute-a-def-or-script), [`async`](language.md#run-async-concurrent-execution-with-handles), and [Arguments and `stdin`](language.md#arguments-and-stdin).

### `catch` / `recover`

```ebnf
catch_bindings   = "(" IDENT ")" ;
catch_body       = def_step | "{" { def_step } "}" ;
recover_bindings = "(" IDENT ")" ;
recover_body     = def_step | "{" { def_step } "}" ;
```

For the recovery-body binding, the retry loop, mutual exclusion, and where `catch` / `recover` may attach, see [Language — `catch` and `recover`](language.md#catch-and-recover).

### `prompt`

```ebnf
prompt_stmt    = "prompt" ( prompt_body | prompt_call ) [ returns_clause ] ;
prompt_body    = double_quoted_string | IDENT | "${" IDENT [ "." IDENT ] "}" | triple_quoted_block ;
prompt_call    = REF "(" [ call_args ] ")" ;
returns_clause = "returns" type_expr ;   (* unquoted; a prompt returns a record, a script a record or a list *)
type_expr      = scalar | enum | record | array | type_ref ;
opt_type       = type_expr [ "?" ] ;   (* T? — record field, def parameter, def return type, fold accumulator *)
scalar         = "string" | "number" | "boolean" ;
enum           = STRING { "|" STRING } ;
record         = "{" [ field { sep field } [ sep ] ] "}" ;
field          = IDENT ":" opt_type ;
sep            = "," | NEWLINE ;
array          = "[" type_expr "]" ;
type_ref       = IDENT | IDENT "." IDENT ;   (* any name but a scalar keyword; resolved, not case-checked *)
TYPE_NAME      = UPPER { ALNUM | "_" } ;   (* the declared name in a type declaration *)
```

Every type position uses this one `type_expr` grammar: a `type` declaration, a `def` parameter and return type, a defaulted named-prompt parameter, a `const` annotation, a `fold` accumulator, a `channel` payload, and every `returns`. Types are read from the same tokens as the rest of the file, so a type error points at the offending token. A `returns` takes an unquoted type, written the same way as `type` and `def f(): T`: `returns { status: "approve" | "reject", notes: string }`, `returns [Item]`, or `returns Review` / `returns lib.Review`. In a `type` declaration and in every `returns` (on a prompt, a named or nested script, or an `import script`), a record or list may continue over later lines while its `{` or `[` is open. A `def` return type must fit on the `def` line, so give a longer record a name with `type R = { … }` and write `def f(): R {`. The old quoted form `returns "{ … }"` is `E_PARSE` (`returns takes an unquoted type, not a string: returns { … }`). The scalars are exactly the keywords `string`, `number`, and `boolean`. Any other name is a `type_ref`, resolved against the module's types and imports; an unknown name is `E_VALIDATE` at that name. A prompt returns a record; a script may also return a list (`returns [string]`, `returns [Item]`, or a named list type), as described in [Language — `script`](language.md#script). The `?` suffix (`opt_type`) is accepted only on a record field, a `def` parameter, a `def` return type, and a `fold` accumulator: `[type?]` is `E_VALIDATE` (`array elements cannot be optional`), a bare `type?` anywhere else (such as `type X = T?`) is `E_VALIDATE` (`a type cannot be optional; write ? where the type is used`), and the old `name?: type` spelling is `E_PARSE` (`optional is written on the type: name: T?`). For the match rules, error codes, canonical JSON, the capture requirement, and named-prompt invocation, see [Language — `prompt`](language.md#prompt-agent-interaction), [Named prompts](language.md#named-prompts), and [Type declarations](language.md#type-declarations).

### `const`

```ebnf
const_decl_step = "const" IDENT [ ":" type_expr ] "=" const_rhs ;
const_rhs       = double_quoted_string | triple_quoted_block | bare_value
                | call_ref | inline_script | "async" call_ref
                | "stdin" stdin_producer "->" stdin_stage { "->" stdin_stage }
                | "prompt" ( prompt_body | prompt_call ) [ returns_clause ]
                | "match" IDENT "{" { match_arm } "}" | record_lit | array_lit | comprehension | fold | REF { "." IDENT | "[" ( integer | IDENT ) "]" } "??" ( STRING | NUMBER | "true" | "false" | record_lit | array_lit | IDENT ) ;  (* ?? coalesce: the left side is a field path of any depth, including indexing xs[i]; also valid in ${…} / if / match / for / send / stdin / call args / record & array literal values / comprehension elements; binds tighter than == != =~ !~ *)
record_lit      = "{" [ IDENT ":" lit_value { sep IDENT ":" lit_value } [ sep ] ] "}" ;
array_lit       = "[" [ lit_value { sep lit_value } [ sep ] ] "]" ;
lit_value       = STRING | NUMBER | "true" | "false" | subject_ref [ "??" ( STRING | NUMBER | "true" | "false" | record_lit | array_lit | IDENT ) ] | record_lit | array_lit | [ "async" ] call_ref | inline_script | prompt_stmt | "match" IDENT "{" { match_arm } "}" ;  (* a REF field value may carry a ?? coalesce (field value / array element / comprehension element), same default grammar as const_rhs *)
comprehension   = "[" ( lit_value | "async" ( call_ref | prompt_stmt ) ) "for" IDENT "in" subject_ref [ "??" array_lit ] [ "if" condition ] "]" ;  (* list comprehension; a REF element carries the same ?? coalesce as any lit_value; async elements are const/return/record-field only *)
fold            = subject_ref [ "??" array_lit ] "fold" "(" IDENT ":" opt_type "=" ( STRING | NUMBER | "true" | "false" | record_lit | array_lit | IDENT ) "," IDENT ")" "{" { def_step } "}" ;  (* postfix fold; the starting value is the ?? default grammar; const/return only *)
```

For the RHS forms, the immutable-binding rules, the `const name: type_expr = value` annotation (an assignability check over any value), and record / array literals — data vs producing fields, `async` fields, assignability, and the `catch` / `recover` rejection — see [Language — `const`](language.md#const-bind-a-value) and [Record literals](language.md#record-literals). The producing `lit_value` forms (`call_ref` / `inline_script` / `prompt_stmt` / `match`, and `async call_ref`) are allowed in a `const` / `return` literal only; a call or prompt inside a call-argument / `send` literal is `E_PARSE`. A `??` coalesce (`<field path> ?? <default>`) is a data form, allowed as a field value / array element in every literal position (including a call-argument / `send` literal); its typing is owned by [Language — Optional values](language.md#optional-values). A `comprehension` `[ <element> for x in xs [ if … ] ]` is allowed wherever an `array_lit` is (`const`, `return`, call arguments, record-literal fields, `send`); the filter reuses the `if` `condition` grammar, and the element may be `async` (a call / prompt) only in a `const` / `return` / record-literal position — see [Language — Comprehensions](language.md#comprehensions).

### `return`

```ebnf
return_stmt  = "return" return_value ;
return_value = double_quoted_string | triple_quoted_block | "$" IDENT | "${" IDENT "}" | IDENT | NUMBER | "true" | "false"
             | call_ref | inline_script
             | "prompt" ( prompt_body | prompt_call ) [ returns_clause ]
             | "match" IDENT "{" { match_arm } "}" | record_lit | array_lit | comprehension | fold ;
```

For the return forms, their desugaring, and record / array literals, see [Language — `return`](language.md#return-managed-return-value) and [Record literals](language.md#record-literals). A `fold` (`SOURCE fold (acc: T = init, x) { … }`) is a value in a `const` / `return` only; its source / accumulator / starting-value / body rules and the `return`-yields-the-accumulator semantics are owned by [Language — fold](language.md#fold).

### `send`

```ebnf
send_stmt = "send" send_rhs "->" (IDENT | IDENT "." IDENT) ;
send_rhs  = double_quoted_string | triple_quoted_block | "$" IDENT | "${" … "}"
          | call_ref | shell_fragment | record_lit | array_lit | comprehension ;   (* literals here are data-only *)
```

For payload forms and dispatch, see [Language — `send`](language.md#send-channel-message); a `send` literal is data-only (see [Record literals](language.md#record-literals)).

### `log` / `logerr` / `logwarn`

```ebnf
log_stmt     = "log" ( double_quoted_string | triple_quoted_block | IDENT | "${" IDENT [ "." IDENT ] "}" | inline_script ) ;
logerr_stmt  = "logerr" ( double_quoted_string | triple_quoted_block | IDENT | "${" IDENT [ "." IDENT ] "}" | inline_script ) ;
logwarn_stmt = "logwarn" ( double_quoted_string | triple_quoted_block | IDENT | "${" IDENT [ "." IDENT ] "}" | inline_script ) ;
```

For the bare-identifier and inline-script forms, see [Language — `log` / `logerr` / `logwarn` / `fail`](language.md#log-logerr-logwarn-fail).

### `fail`

```ebnf
fail_stmt = "fail" ( double_quoted_string | triple_quoted_block | "${" IDENT [ "." IDENT ] "}" ) ;
```

For `fail`'s abort behaviour, see [Language — `log` / `logerr` / `logwarn` / `fail`](language.md#log-logerr-logwarn-fail).

### `if`

```ebnf
if_stmt        = "if" condition "{" { def_step } "}" { else_if_clause } [ "else" "{" { def_step } "}" ] ;
else_if_clause = "}" "else" "if" condition "{" { def_step } ;
condition      = unary_cond { "&&" unary_cond } { "||" unary_cond { "&&" unary_cond } } ;  (* && binds tighter than ||; both left-associative *)
unary_cond     = "!" "(" condition ")" | "(" condition ")" | ( call_ref | subject_ref ) [ "??" ( STRING | NUMBER | "true" | "false" | IDENT ) ] if_op if_operand ;  (* ! only before a parenthesized group; call_ref is a def / script call with the same arguments as a call statement *)
subject_ref    = IDENT { "." IDENT | "[" ( integer | IDENT ) "]" | ( ".join" | ".split" ) "(" ( double_quoted_string | IDENT ) ")" | ".lines" "(" ")" } ;  (* field path: deep access r.a.b, indexing xs[i] (chainable), length xs.length, array join xs.join(sep), string split s.lines() / s.split(sep); an index is a non-negative integer literal or a number-typed name; a join / split separator is a double-quoted string literal or a string-typed name *)
if_op          = "==" | "!=" | "=~" | "!~" | "<" | "<=" | ">" | ">=" ;
if_operand     = double_quoted_string | "/" regex_source "/" | NUMBER | "true" | "false" | subject_ref | call_ref ;  (* true / false only with == != ; a bare number-typed subject_ref or call_ref operand is accepted only with < <= > >= *)
```

A string operand is compared literally and is not interpolated, so of the two [single-line string](#lexical-rules) escapes only `\"` applies here and `\$` stays as written. Because `\"` is an escape, `if x == "a\\" {` is an unterminated string (`E_PARSE`). A regex operand is unaffected, because `\/` does not end it. A `NUMBER` operand is an integer or decimal literal, optionally negative (`7`, `0.5`, `-1`); `<` / `<=` / `>` / `>=` also accept a `number`-typed name or field path on the right, and `==` / `!=` accept a number literal (but not a bare name — `if a == b` stays `E_PARSE`). `true` / `false` are boolean literals on the right of `==` / `!=` only. Arithmetic (`+ - * /`) in a condition is `E_PARSE` (`arithmetic is not supported; compute it in a script`). A whole condition sits on the `if` line. A `subject_ref` immediately followed by `(` is a `call_ref`, except a `.join(sep)`, `.split(sep)`, or `.lines()` hop.

For call subjects, precedence, short-circuiting, and operator/operand pairing, `else` / `else if` desugaring, and value semantics, see [Language — `if`](language.md#if-conditional-guard). The same field-path form — indexing (`xs[i]`, optional `T?`), length (`xs.length`, `number`), array join (`xs.join(sep)`, `string`), and string split (`s.lines()` / `s.split(sep)`, `[string]`) — is accepted in every value / subject position (`${…}`, call args, `return`, `send`, record-literal fields, the left of `??`); its typing is owned by [Dot notation](language.md#prompt-agent-interaction).

### `match`

```ebnf
match_stmt      = "match" subject_ref "{" match_arms "}" ;
match_arms      = match_arm { NEWLINE match_arm } | match_arm { "," match_arm } ;
match_arm       = match_pattern "=>" arm_body ;
match_pattern   = match_alternand { "|" match_alternand } | "_" ;
match_alternand = double_quoted_string | "/" regex_source "/" | "true" | "false" ;  (* true / false: a boolean subject; not in mock prompt arms *)
arm_body        = double_quoted_string | triple_quoted_block
                | IDENT | IDENT "." IDENT
                | "${" interpolation "}"
                | call_ref "(" [ call_args ] ")"
                | "fail" double_quoted_string ;
```

For subject rules, alternation, arm delimiters, arm bodies, and the expression form, see [Language — `match`](language.md#match-pattern-match).

### `for`

```ebnf
for_each_stmt = "for" IDENT "in" IDENT { "." IDENT | ( ".join" | ".split" ) "(" ( double_quoted_string | IDENT ) ")" | ".lines" "(" ")" } "{" { def_step } "}" ;
```

The source is a bare identifier or a dotted field reference (`r.a.b`). `for` iterates typed arrays (`[T]`) only; a string source is `E_VALIDATE`. The source itself is not indexed — to loop an indexed element, bind it to a `const` first and iterate that. For the array-only rule, element typing, and iterator scope, see [Language — `for`](language.md#for-iterate-the-elements-of-an-array).

## Inline scripts

```ebnf
inline_script = oneline_script_body "(" [ call_args ] ")"
              | fenced_script_block "(" [ call_args ] ")" ;
```

For allowed positions, interpolation, `catch` / `recover` attachment, and the emitted name, see [Language — Inline scripts](language.md#inline-scripts).

## String interpolation

Strict rule: every `${` must begin a valid interpolation, otherwise it is `E_PARSE` (reported at the `${` column); `\$` is the escape for a literal `$`. The **covered positions** — every interpolated orchestration string the parser checks — are `log` / `logerr` / `logwarn` / `fail` messages, `prompt` bodies (single-line and `"""`), `const` and `return` strings, call arguments, `send` payloads, match-arm result strings, and `config` values. Script bodies (`'…'`, `'''…'''`) are not covered — bash `$var`, `${arr[0]}`, and `${var:-x}` stay bash. For the accepted interpolation forms and where each is valid, see [Language — String interpolation](language.md#string-interpolation).

## Step output contract

For the per-step status, capture value, and logs, see [Language — Step output contract](language.md#step-output-contract).

## Validation catalog

Validator entry points (`src/transpile/validate.ts` for the outer layer; `src/transpile/validate-step.ts` for the per-step visitor). The `jaiph compile` command surfaces all of these via `collectDiagnostics`.

| Code | Triggers |
|---|---|
| `E_PARSE` | Duplicate config; duplicate top-level names in the unified namespace; a duplicate field name in a record type or record literal (`duplicate field "<name>" in record type`, see [Language — type declarations](language.md#type-declarations)); invalid keys/values; any `${…}` in an orchestration string that is not a valid interpolation — whitespace in the braces, an operator or shell expansion (`${var:-x}`), an empty `${}`, a trailing dot, a missing `}`, or a space before `[` — `invalid interpolation "${…}"; write \${ for a literal ${` at the `${` column; a bare `$name` / `$N` in an orchestration string (`cannot use bare interpolation; use ${name} instead of $name, or \$ for a literal $`); `$(…)` command substitution in orchestration strings (use a script, or `\$` for a literal `$`); Jaiph `${identifier}` interpolation in one-line script bodies; `prompt … returns` without `const` capture; a malformed type (empty union, trailing `\|`, an unterminated or empty bracket, postfix `[]`), reported at the offending token; a `'` in a type, even an unclosed one (`single-quoted strings are not supported; use double quotes ("...") instead` right after `returns`, otherwise `unexpected character "'" in type`); a multi-line `returns {` or `returns [` left open that takes the enclosing block's `}`, where the `unterminated block, expected "}"` error adds where the type opened (`the record type opened at <line>:<col> may have taken it; close that type first`); a quoted `returns "…"` (`returns takes an unquoted type, not a string: returns { … }`); `name = prompt …` / non-`const` capture; an optional parameter written on the name (`name?`, `name?: T` — `optional is written on the type: name: string?`), an untyped parameter default (`name = "x"` — `a parameter default needs a type: write name: string = "x"`), an optional parameter carrying a default (`name: T? = "x"` — `a parameter is either optional (T?) or has a default, not both`), or an optional / defaulted parameter before a required one (`optional parameters must come after required ones`); leading `run` (removed keyword — `run name()`, `return run name()`, `const x = run name()`); assignment without `const`; top-level `local`; invalid send RHS; trailing shell redirection after a call; trailing text after a single-line `log` / `logerr` / `logwarn` / `fail` / `return` string (`unexpected content after <keyword> string: '…'`), where a trailing `#` comment is still allowed; arguments after `catch` / `recover`; bare `catch` / `recover` without binding; nested inline captures; removed `wait` keyword; match arm body outside the [arm-body grammar](#match) (`return …`, inline script, unknown verb, any other form); invalid parameter names; missing `{` on definition line; a `type` name that does not start with an uppercase letter; a `type` declaration inside a def body (`type declarations are top-level only`); a producing field (a call or prompt) inside a call-argument or `send` literal (`bind the call to a const first; calls cannot be nested inside call arguments`), or `async` on a non-call [record-literal field](language.md#record-literals) (`async must be followed by a call in a record literal field, e.g. { a: async f() }`); `catch` / `recover` on a record / array literal step (`bind the call to its own const to handle its failure`); a `??` default that is not a literal or a bare name — a call, prompt, inline script, nested `??`, or parenthesised form (`?? default must be a literal or a name`); a malformed index on the left of a `??` (`r.xs["a"] ?? ""`) reports the index problem (`an index must be a non-negative integer literal or a number-typed name`); an `if` / filter operand that mismatches its operator — a regex after `==` / `!=`, a non-regex after `=~` / `!~`, or a non-number after `<` / `<=` / `>` / `>=` (`operator "<" requires a number operand (7, 0.5, or a number field), not a string`); arithmetic in a condition (`arithmetic is not supported; compute it in a script`); a bare name on the right of `==` / `!=` (`if right side must be a string, regex, number, true or false literal`); an `if` with no comparison (`if needs a comparison: if r.ok == true { … } for a boolean, or if r.ok == "value" { … }`), including a bare call (`if is_src(f) {`) or a bare part of `&&` / `\|\|`; `!` before a bare comparison (`"!" negates a parenthesized group only: write !(<condition>), or use != for one comparison`); a `true` / `false` arm in a `mock prompt` block; a `.join` / `.split` literal separator holding a double quote (`"\""`) inside `${…}` or in a `const`, `return`, or `send` value (`a separator containing a double quote is not supported here; bind it to a const first`), see [Language — Dot notation](language.md#prompt-agent-interaction). |
| `E_SCHEMA` | Not emitted by the compiler. A malformed type anywhere, including in a `returns` (an empty `returns`, a malformed `field: type` entry, an empty union, a trailing `\|`, an unterminated or empty bracket, postfix `[]`), is `E_PARSE`; an unknown type name is `E_VALIDATE`. |
| `E_VALIDATE` | Unknown def / script; duplicate import alias; a binding that reuses a visible name (a module top-level name or an enclosing binding: `name "<x>" is already bound as <kind> at <file>:<line>; pick another name`, see [Language — No shadowing](language.md#no-shadowing)); forbidden Jaiph usage inside `$(…)`; dot notation on non-prompt variable or invalid field name; indexing a non-array (`"<name>" is not an array; it cannot be indexed`), a non-number index (`index "<k>" must be a non-negative integer or a number; declare it const <k>: number = 1`), or `.length` on a non-array (`.length is only valid on arrays; "<name>" is not an array`); `.join(sep)` on a non-array (`.join is only valid on arrays; "<name>" is not an array`) or on an array of non-scalars (`join needs scalar elements; map them first, for example [x.name for x in xs].join(", ")`); `.lines()` / `.split(sep)` on a non-string (`.lines() needs a string; "<name>" is a record`) or with a literal empty separator (`.split needs a non-empty separator; "" splits nothing`); a wrong argument count for `.join` / `.split` / `.lines` (`s.split(…): takes one separator, a double-quoted string or a name: .split(",")`, `s.lines(…): takes no arguments: .lines()`); bare identifier argument referencing an unknown variable; unquoted `${…}` in call-argument position; `${ident}` referencing an unknown variable in orchestration strings; arity mismatch; match arm: unknown bare identifier in a body, invalid regex, wildcard count other than one, no arms; shell redirection (`>`, `>>`, `|`, `&`) inside unquoted call-argument text; `stdin` connect targeting a non-script; type crossings (`prompt` on a script, calling a string, `const x = scriptName`, `${scriptName}`); an unknown, non-exported, or recursive named type in a `type` declaration or a `returns <TypeName>` reference, or a `returns <TypeName>` naming a non-record type (`returns type "<name>" must be a record`; on a script, which may also return a list, `returns type "<name>" must be a record or a list`); a value not assignable to an annotated `const`'s type (a field-path mismatch, a string for a record type, a missing or extra field); an unannotated `[]` (`annotate it: const <name>: [string] = []`), or an array literal whose elements share no common type; a `match` whose arms share no common type (`match arms have no common type: arm … does not fit the type of arm …`), see [Language — `match`](language.md#match-pattern-match); a reserved record field name `__proto__` / `constructor` / `prototype` in a `type`, an inline type (including one in a `returns`), or a record literal (`field name "<name>" is reserved`); a bare optional value (`T?`) used where a definite value is required (`"<path>" is optional; write <path> ?? <default>`) — including an optional argument passed to a required or untyped parameter; `?? <default>` on a left side that is already definite, at the `??` column (`"<path>" is never missing; remove ?? and its default`); a `?? <default>` outside a string interpolation not assignable to the optional's type `T` (`default for "<path>": <assignability message>`); a parameter default (`name: T = default`) not assignable to `T` (`parameter "<name>" default is not assignable to <T>: …`) or naming something other than a module-level const (`parameter "<name>" default: unknown name "<x>"`); a plain string used where a record type is expected — an annotated `const`, a typed def return, a typed def / named-prompt parameter at a call site, or a typed `channel` payload — names the position and adds the record hint (`def "<name>" returns <T>, got string; text becomes a record only through a prompt or script that declares returns <T>`; `argument "<p>" of "<def>" is <T>, got string; …`; `channel "<name>" carries <T>, got string; …`); a typed def whose body can finish without a `return` (`def "<name>" declares : <T> but can finish without returning one`); a channel route target whose first parameter is a different record type (`route target "<name>" first parameter "<p>" is <X>, but channel "<name>" carries <T>`); an `if` / `match` comparison of an enum-typed field against a value outside the enum (`enum field "<f>" allows "a" | "b"; got "<x>"`), or an `if` / `match` subject that is a whole record or array, including a call that returns one (`compare a field of "<name>", not the whole record`); a numeric `if` / filter comparison (`< <= > >=`, or `== / !=` with a number) whose subject or operand is not statically `number` (`"<name>" is a string; < compares numbers`, `"<name>" is a number; compare it with a number, not a string`); a `true` / `false` operand or `match` arm on a subject that is not statically `boolean` (`"<name>" is a string; == true compares booleans`, `"<name>" is a number; true / false arms match a boolean`), or a string literal compared with / matched against a `boolean` subject (`"<name>" is a boolean; compare it with true or false, not a string: <name> == true`). See [Language — Optional values](language.md#optional-values). |
| `E_IMPORT_NOT_FOUND` | Import target does not exist (module or script). |

### Validation rules

1. At most one `config` block per file and per def. Def `config` must precede steps. Def `config` allows only `agent.*` / `run.*`.
2. Config values are type-checked. `agent.backend` must be `cursor`, `claude`, or `codex`.
3. Import aliases must be unique. Import targets must exist.
4. Unified per-module namespace: channels, defs, scripts, script-import aliases, and top-level `const` share one namespace. Duplicate top-level names fail at parse time (`E_PARSE`); duplicate import aliases fail in validation (`E_VALIDATE`).
5. A call targets a def or a script. The same rules apply to `return ref()` and `${ref()}`. `recover` is legal on every call.
6. Channel references in `send` must resolve to declared channels. Route targets must be defs with 1 to 3 parameters (message, channel, sender). Inline routes in def bodies are `E_PARSE`.
7. `catch` / `recover` argument ordering — all call args appear before `catch` / `recover`.
8. Shell redirection (`>`, `>>`, `|`, `&`) on a call is rejected — trailing operators are `E_PARSE`; operators in unquoted call-argument text are `E_VALIDATE`.
9. Type crossings produce specific `E_VALIDATE` messages (see [Types](#types)).
10. Nested calls appear bare in argument position (`foo(bar())`); there is no `run` keyword.
11. `for iter in source` — `source` must be a statically-array value (`[T]`); the loop iterates its elements. A string is `E_VALIDATE` (`for iterates arrays only; "<name>" is a string. Loop over its lines with for x in <name>.lines(), or have the producing script or prompt declare returns { items: [string] } and iterate that`); a whole record (`"<name>" is a record; iterate one of its array fields`), an optional array field (`"<name>" is optional; write <name> ?? <default>`), a non-array field, or an unknown name is `E_VALIDATE`. The source itself is not indexed; bind an element to a `const` and iterate that. A **comprehension** `[ <element> for x in xs [ if … ] ]` obeys the same source rule and produces `[T]` (`T` = the element's static type); a bare `T?` element without `??` is `E_VALIDATE`, and `async` on a non-call/prompt element or `catch` / `recover` on the step is `E_PARSE` — see [Language — Comprehensions](language.md#comprehensions).
12. `SOURCE fold (acc: T = init, x) { … }` — a postfix fold (a `const` / `return` value). `SOURCE` obeys the same array-source rule as `for` (rule 11; an optional array source needs `?? []`). A missing type annotation or starting value is `E_PARSE` (`fold needs a typed accumulator with a starting value: fold (acc: T = init, x)`), and `catch` / `recover` on the fold itself is `E_PARSE`. `T?` is `E_VALIDATE` (the accumulator must be definite); a starting value not assignable to `T`, a body path without `return`, a `return` not assignable to `T`, and `async` anywhere in the body are each `E_VALIDATE`. `acc` / `x` are scoped to the body (out of scope after the fold). See [Language — fold](language.md#fold).

## Build artifacts

`jaiph run` and `jaiph test` do not transpile defs to shell. `buildScripts` emits only per-`script` executable files under `scripts/`, one per source form below. A module-level script name carries a `__<hash>` suffix that is unique per module, so two modules that both declare `script <name>` emit to distinct files and a call always runs its own module's body. See [Architecture](architecture.md) for how the suffix is derived and why.

| Source form | Emitted artifact |
|---|---|
| `script name = [<tag>]'…'` (single-line) | `scripts/<name>__<hash>` with `#!/usr/bin/env bash` (or `#!/usr/bin/env <tag>`). |
| `script name = <tag>'''…'''` (fenced) | `scripts/<name>__<hash>` with `#!/usr/bin/env <tag>` or the manual `#!` line. |
| `` 'body'(args) `` / `<tag>'''body'''(args)` | `scripts/__inline_<12-hex>` with the deterministic name from `inlineScriptName`. |
| `script name = …` **nested inside a def** | `scripts/__nested_<12-hex>` with the deterministic name from `nestedScriptName` (hash of name, interpreter tag, `use` keys, and body). Same interpreter/shebang path as a top-level script; the OS exec bit is not required. |
| `import script "path" as name` | Copied verbatim to `scripts/<name>__<hash>` with its original shebang preserved; the runtime resolves it through `JAIPH_SCRIPTS` like any other script. |

Defs, prompts, channels, and control flow are interpreted by `NodeWorkflowRuntime` from the AST. There is no def-level shell emission. Script subprocesses inherit the runner's `process.env` plus Jaiph metadata.

## Related

- [Language](language.md) — step semantics and runtime behaviour.
- [CLI — `jaiph format`](cli.md#jaiph-format) — formatter rules and idempotence.
- [Configuration](configuration.md) — config-key semantics referenced by the grammar.
