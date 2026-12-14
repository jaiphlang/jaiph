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

## Parse usage reset times that carry a date ("resets Dec 14 at 9:50pm")

Superseded, not to be implemented: Jaiph does not detect usage limits or parse reset times (see "Remove jaiph usage and GET /usage from Jaiph"). Reset times are read by the stdlib usage.jh (task "Add usage.jh to the jaiphlang stdlib").

## Compare boolean values with true and false in conditions #dev-ready

A `boolean` field cannot be tested with a boolean literal, but it can be compared with a string, so programs fall back to stringly comparisons that the type checker cannot help with.

### Current behavior

With `type R = { ok: boolean }` and `r: R`:

- `if r.ok == true {` → `E_PARSE if right side must be a string or regex literal`.
- `if r.ok != false {` → the same error.
- `if r.ok {` → `E_PARSE if needs a comparison`.
- `if r.ok == "true" {` compiles and works, comparing the canonical text.
- `match r.ok { "true" => … }` compiles and works.
- In a comprehension filter, `[x.id for x in xs if x.ok == true]` → `E_PARSE invalid comprehension`.

### Required behavior

- `==` and `!=` accept the literals `true` and `false` as the right side in `if`, `else if` and comprehension filters. The subject (a name, field path, index, or `?? <default>` coalesce) must be statically `boolean` (`E_VALIDATE` otherwise, naming the subject's type). An optional boolean needs `?? <default>`.
- Comparing a `boolean`-typed subject with a string literal (`r.ok == "true"`) is `E_VALIDATE`, with a hint to write `r.ok == true`. This is breaking, which hard-rewrite rules allow. An untyped (string) subject keeps comparing with string literals.
- `match` on a `boolean`-typed subject takes `true` / `false` arm patterns. A string-literal arm on a boolean subject is `E_VALIDATE` with the same hint.
- A bare `if r.ok {` stays an error, with the message changed to suggest `if r.ok == true {`.
- The formatter, tree-sitter grammar, and VS Code / Zed highlighting accept the new forms.

### Acceptance

- Parser and validator tests for every form above, in `if`, `else if`, a comprehension filter and `match`, including the `E_VALIDATE` cases (string literal on a boolean, `true` on a string or number subject, a bare optional boolean).
- A runtime test where `true`/`false` records take the expected branches and a filter keeps only the `true` elements.
- docs/language.md (`if` operators table, comprehensions, `match`) and docs/grammar.md updated.

## Allow typed record and array literals in module-level const #dev-ready

A module-level `const` can only be a string, a bare identifier or a number. Programs whose configuration is structured data (an ordered roster of `{backend, model}` per tier, a list of limits) have to keep it in a string and parse it in a script, or wrap it in a def that returns a literal.

### Current behavior

```jaiph
type Agent = { backend: "claude" | "cursor", model: string }
type Tier = { name: "deep" | "quick", agents: [Agent] }

const roster: [Tier] = [
  { name: "deep", agents: [{ backend: "claude", model: "opus" }] },
  { name: "quick", agents: [{ backend: "claude", model: "sonnet" }] },
]
```

`E_PARSE unsupported top-level statement` on the first element line. The single-line form fails as well. The workaround is `def roster(): [Tier] { return [ … ] }`, called before every use, which adds a step to every run tree.

### Required behavior

- A module-level `const` may be a record or array literal, single- or multi-line, with the same literal grammar as a def-level `const` (data only: no calls, prompts or inline scripts inside; `E_PARSE` otherwise). It may carry an annotation (`const roster: [Tier] = …`), checked for assignability (`E_VALIDATE` naming the first differing field). Without an annotation it has the literal's inferred type.
- Such a const is a record/array binding everywhere a module const is visible: field access, indexing, `.length`, `.join`, `for`, comprehensions, call arguments to typed parameters (checked like any record), `${…}` interpolation (canonical JSON), and as a `??` default or a parameter default (`def pick(tiers: [Tier] = roster)`).
- `export const` is not added by this task: visibility across `import` stays as it is today for module consts. If module consts are not importable today, a typed one is not importable either.
- A typed module const is evaluated once per run, not per use, and does not appear as a step in the run tree.
- The formatter round-trips it. `jaiph graph` shows it like other consts.

### Acceptance

- Parser, validator and runtime tests for the example above (multi-line, trailing comma, annotation), an unannotated literal, a mismatching annotation (`E_VALIDATE`), a call inside the literal (`E_PARSE`), and use as a parameter default and a `??` default.
- A test that using the const in two defs produces no extra run-tree steps.
- docs/language.md (Module surface table, `const`) updated. The string-only sentence is removed.

## Report per-model weekly quota in jaiph usage

Superseded, not to be implemented: reading plan usage moves out of Jaiph into Jaiph Factory (`flows/lib/usage.jh`), and the task "Remove jaiph usage and GET /usage from Jaiph" removes the command. Per-model weekly figures are read in the factory's usage.jh.

## Return parameter and result schemas from GET /defs #dev-ready

A `jaiph serve` client cannot learn a def's parameter types when the server hides its docs. Jaiph Factory runs its workers with `JAIPH_SERVE_EXPOSE_DOCS=false`, so `/openapi.json` is a 404, and `GET /defs` lists parameter names only. A client that talks to workflow sets of different ages has to send each parameter in the shape that def declares: a typed `readings: [Reading]?` takes a JSON array and may be omitted, an untyped `readings` takes text. It cannot tell them apart today without speaking MCP (`tools/list`).

### Current behavior

`GET /defs` (`handleDefs` in `src/cli/serve/routes-rest.ts`) returns `{defs: [{name, description, params}]}`, with `params` a list of names. The JSON Schemas exist on each tool spec (`inputSchema`, and `outputSchema` for a def with a definite record return, in `src/cli/shared/mcp-tools.ts`), but only `tools/list` and `/openapi.json` expose them.

### Required behavior

- Each entry of `GET /defs` also carries `input_schema`: the same object as the MCP `inputSchema` for that def (properties per parameter with their JSON Schema, `required` for the required ones, `default` for a defaulted one, the `# param:` descriptions). It also carries `output_schema` when the def has one, the same object as MCP's `outputSchema`, and the key is absent otherwise. `params` stays as it is.
- The response is the same whether docs are exposed or hidden, and needs the same `inspect` capability as today.
- The OpenAPI document's schema for `/defs` describes the two new fields.

### Acceptance

- A serve test with docs hidden: a def with an untyped parameter, an optional typed array of records, a defaulted string, and a typed return. `GET /defs` returns `input_schema` equal to what `tools/list` returns for it (same object, compared deeply) and `output_schema` for the typed return only.
- A test that an untyped def's `input_schema` lists every parameter as a required string.
- docs/cli.md (endpoint table) and docs/serve.md describe the fields.

## Typed values in test steps: record arguments, field reads and canonical captures #dev-ready

A `*.test.jh` file cannot test a typed def the way the program calls it. Record and array literals compile as call arguments but fail at run time, a captured record cannot be read by field, and a captured record is printed in a different JSON form from the one `${r}` gives, so expectations depend on whitespace.

### Current behavior

With `export def has_capacity(readings: [Reading]): Choice` in `agents.jh`:

- `const out = agents.has_capacity([{ provider: "claude", logged_in: true }])` in a test block compiles, and the test fails with `def exited with status 1` and no other message. The same call with JSON text, `agents.has_capacity("[{\"provider\":\"claude\",\"logged_in\":true}]")`, passes, although a string argument to a typed parameter is `E_VALIDATE` in a def body.
- A call whose literal argument spans several lines is `E_PARSE unrecognized test step`.
- `const deep = out.tiers.deep` is `E_PARSE unrecognized test step`.
- A double-quoted argument containing parentheses, such as `usage.claude_from_text("Current week (all models): 1% used")`, is `E_PARSE unrecognized test step`, although the language docs say a quoted argument keeps its exact text, `)` included.
- A bare identifier naming a module-level `const` of the test file (`const sample = """…"""` at top level, then `usage.claude_from_text(sample)` in a test) compiles and passes the text `sample`, not the const's value.
- The captured `out` is `{"ok": true, "why": "", …}` (spaces after `:` and `,`), while `${out}` in a def body is the canonical `{"ok":true,"why":"",…}`. `expect_equal a b` between two captures of the same record shape fails with an empty message.

### Required behavior

- Test-step call arguments take the same forms as a call in a def body: record and array literals (data only), on one or several lines, checked against typed parameters at compile time with the same rules and messages. A string argument to a typed parameter is `E_VALIDATE`, as in a def body.
- A test step may bind `const name = <capture>.<field path>`, with indexing and `.length`, typed like in a def body. An optional path needs `?? <default>`.
- A captured typed result is a record in the test scope. When it is compared as text (`expect_*`), it is its canonical JSON, the same text `${r}` gives.
- `expect_equal` between two names compares their canonical JSON, and on failure prints both values (shortened like the other expectation messages).
- A quoted argument keeps its exact text, parentheses included, as in a def body.
- A bare identifier argument resolves to a test-block `const` or a module-level `const` of the test file, and an unknown name is `E_VALIDATE`. It is never passed as its own name.
- When a test step's call fails before its first step (an argument that does not match), the failure message says why, not only the exit status.

### Acceptance

- Tests over a typed def with record, nested-record and array parameters: a one-line literal, a multi-line literal, a mismatching literal (`E_VALIDATE` at compile time), and a string argument (`E_VALIDATE`).
- Tests for field-path bindings (nested, indexed, `.length`, optional with `??`) and their compile errors.
- A test that a captured record's text equals the def body's `${r}` for the same value, and that `expect_equal` between two equal captures passes and between two different ones prints both.
- Parser tests for a quoted argument with `(`, `)` and `,` inside, and a runtime test that a module-level const argument passes its value (and that an unknown name is `E_VALIDATE`).
- docs/testing.md describes typed arguments, field reads and canonical captures.

## Remove jaiph usage and GET /usage from Jaiph #dev-ready

Jaiph calls prompts; it does not know about plan usage, limits or spend. Everything 0.17.0 added for that moves out of the core. A program that gates on usage reads it in a workflow with the stdlib `usage.jh` (task "Add usage.jh to the jaiphlang stdlib"), and a program that tracks limits or spend reads its own agents' output.

### Current behavior

0.17.0 added four usage features to the core:

1. `jaiph usage [--json] [--backend …]` (`src/cli/commands/usage.ts`), the reader `src/cli/shared/agent-usage.ts`, `GET /usage` on `jaiph serve` with its OpenAPI entry, and `usage` as a reserved route name (a served def named `usage` refuses to start).
2. A prompt whose backend reports a usage or rate limit ends with `PROMPT_END` status `"limit"` and is not retried (`src/runtime/kernel/prompt-limit.ts` and its callers in the backends).
3. `resets_at` on that `PROMPT_END`, parsed from the backend's message (`parseResetText`).
4. `usage` (`{input_tokens, output_tokens, cache_read_tokens, cache_write_tokens}`) and `cost_usd` on `PROMPT_END` (`src/runtime/kernel/prompt-usage.ts`).

### Required behavior

- Remove all four. `jaiph usage` is an unknown command with the usual message, `GET /usage` is a 404, and a def named `usage` is served again at `POST /usage`.
- A prompt that fails on a usage limit fails like any other backend failure: a non-zero numeric `PROMPT_END` status, retried on the configured schedule (`JAIPH_PROMPT_RETRY_DELAYS` / config), with no special case. `PROMPT_END` never carries `"limit"`, `resets_at`, `usage` or `cost_usd`.
- Keep the security work that came with these features where other code uses it (credential redaction, terminal-control stripping). Move any helper still needed out of the removed modules.
- docs (cli.md, serve.md, configuration.md on prompt retry, architecture.md contracts, observability.md if it mentions them) and the CHANGELOG say what was removed (breaking, allowed by hard-rewrite rules) and point to the stdlib `usage.jh`.

### Acceptance

- A CLI test that `jaiph usage` is an unknown command; a serve test that `GET /usage` is a 404 and that a def named `usage` is served.
- A runtime test: a stub claude backend that fails with `Claude AI usage limit reached|1765741800` is retried on the configured schedule (set to short delays in the test), and its `PROMPT_END` events have a numeric status and no `resets_at`.
- A runtime test that a successful claude prompt's `PROMPT_END` has no `usage` or `cost_usd` key, even when the stream's `result` event carries them.
- `npm test` passes with the removed modules and their tests gone.

## Add usage.jh to the jaiphlang stdlib #dev-ready

Reading how much of an agent credential's plan is left belongs in a workflow, beside `git.jh` and `claude.jh` in the stdlib (`.jaiph/libs/jaiphlang/`), not in the core. A program that gates work on usage calls `usage.usage("claude")` and branches on the typed result.

### Current behavior

The stdlib has no usage reader. 0.17.0 has one in the core (`jaiph usage`, `GET /usage`), which the task "Remove jaiph usage and GET /usage from Jaiph" removes. Jaiph Factory has its own typed reader with the same types: `flows/lib/usage.jh` and its tests `flows/lib/usage.test.jh` on the local, unpushed `jaiph-0.17` branch of `../jaiph-factory` (`git -C ../jaiph-factory show jaiph-0.17:flows/lib/usage.jh`). Start from it: its Claude text parsing (session, week, per-model weeks, dated / time-only / weekday reset times) is tested; it reads Cursor and Claude only and has no Codex reading.

### Required behavior

- A new `.jaiph/libs/jaiphlang/usage.jh` exports the types and one def:

  ```jaiph
  export type Quota = { session: number?, week: number? }
  export type ModelWeek = { name: string, week: number, resets_at: string? }
  export type Usage = {
    backend: "claude" | "cursor" | "codex",
    logged_in: boolean,
    quota: Quota?,
    resets_at: string?,
    week_resets_at: string?,
    models: [ModelWeek]?,
    via: string?,
    error: string?,
  }
  export def usage(backend: "claude" | "cursor" | "codex"): Usage
  ```

- `claude` with a stored login runs `claude -p "/usage"` and reads `Current session: N% used`, `Current week (all models): N% used`, every other `Current week (<name>): N% used` line as a `models` entry, and the reset time of each line. Reset times are read in every form Claude prints, including a date (`resets Dec 14 at 9:50pm (Europe/Warsaw)`), as ISO 8601. `claude` with `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` reports `logged_in` from one `GET /v1/models` and no quota, since such a credential cannot read plan usage. `cursor` reports `logged_in` from `cursor-agent models` exiting 0. `codex` reports `logged_in` from one models request with `OPENAI_API_KEY`, and `false` with no request when the key is unset.
- The scripts take the credentials with `use` and never print a credential value, or the name of the variable that holds it, in `error`. A reading has a time limit (120s for claude, 60s for the others), and a timeout is `logged_in: false` with an `error` naming it. A failed reading is a result, never a failed step.
- A stand-in command for tests: `JAIPH_USAGE_CLAUDE_CMD` / `JAIPH_USAGE_CURSOR_CMD`, when granted, replace the `claude -p "/usage"` and `cursor-agent models` commands.

### Acceptance

- `usage.test.jh` beside it covers, with stand-in commands: a full Claude `/usage` text (session, week, two per-model lines, dated and time-only resets), a text with no session line (`logged_in: false` with the first lines in `error`), a timeout, a failing command, Cursor logged in and out, and Codex without a key. Each test checks the typed fields.
- The stdlib's README or the docs page that lists stdlib modules names `usage.jh` and its result.

## Keep the record type of a match whose arms produce records #dev-ready

A `match` used as a value loses the type of its arms. When every arm calls a typed script or def, the result is still a plain string, so a typed def cannot `return match …` and a `const` bound from it has no fields.

### Current behavior

```jaiph
type Usage = { backend: "claude" | "cursor", logged_in: boolean }
script read_claude = 'echo "{\"backend\":\"claude\",\"logged_in\":true}"' returns Usage
script read_cursor = 'echo "{\"backend\":\"cursor\",\"logged_in\":false}"' returns Usage

export def usage(backend: "claude" | "cursor"): Usage {
  return match backend {
    "claude" => read_claude()
    _ => read_cursor()
  }
}
```

`E_VALIDATE def "usage" returns Usage, got string; text becomes a record only through a prompt or script that declares returns Usage`. The workaround is an `if` with a `return` per branch.

### Required behavior

- A `match` expression's static type is the common type of its arms: when every arm (a call, a name, a field path or a record literal) has a type assignable to one type `T`, the `match` is `T`. Records of different shapes, or a mix of a record and a string, is `E_VALIDATE` naming the first arm that differs. A `fail` arm does not count, and a match whose arms are all strings stays a string.
- The value is the arm's record at run time (canonical), so `return match …` in a typed def, `const r = match …` with field access, and passing it to a typed parameter all work.

### Acceptance

- Validator tests: the example above compiles; arms of two different record types are `E_VALIDATE` naming the arm; a `fail` arm next to typed arms is allowed; string arms stay a string.
- A runtime test: the example returns the matching record, and `const r = match …` then `r.backend` reads the field.
- docs/language.md (`match`) says what type a match has.
