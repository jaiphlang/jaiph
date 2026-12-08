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

## Parameter defaults `name: T = default` #dev-ready

Design agreed 2026-12-08, for 0.17.0, to match `fold (acc: T = init, x)`. Implement the whole task in one session, without asking. The package version is already 0.17.0, so write the CHANGELOG entry under `# Unreleased`; the release workflow merges it into 0.17.0.

Today a parameter default (`name = "x"`, `name: T = "x"`) is E_PARSE (`a parameter default value`). Allow a typed default on `def` and named-`prompt` parameters:

```jaiph
def greet(name: string = "world", punct: string = "!") {
  log "hello ${name}${punct}"
}

greet()                    # hello world!
greet("Ann")               # hello Ann!
greet(r.user.name)         # r.user.name is string?: an absent value falls back to "world"
```

Rules:
1. **Form:** `name: T = DEFAULT`. The type is required: an untyped `name = "x"` stays E_PARSE, with a hint to write `name: string = "x"`. `T` must not be optional: `name: T? = x` stays E_PARSE (`a parameter is either optional (T?) or has a default, not both`).
2. **Default value:** the same forms as a `??` default and a `fold` starting value, read with the same shared reader: a string, number, or boolean literal, a record or array literal, or the name of a module-level `const`. It must be assignable to `T` (E_VALIDATE otherwise).
3. **Inside the body** the parameter is the definite `T`; no `??` is needed.
4. **Call sites:** a defaulted parameter is an optional slot.
   - Trailing arguments may be omitted, and an omitted argument takes the default.
   - An argument of type `T?` is accepted, and an absent value falls back to the default (`greet(r.user.name)` compiles; at runtime, absence binds `"world"`). Absence never reaches the body.
   - A `T` argument is used as is.
   - The arity E_VALIDATE for too few arguments counts only required parameters; too many is still an error.
5. **Order:** required parameters first, then a trailing group of defaulted and `T?` parameters in any mix (the existing `optional parameters must come after required ones` rule extends to defaults).
6. **Entry defs** (`jaiph run`, MCP `tools/call`, serve REST):
   - An omitted argument takes the default.
   - An explicit `""` is a present empty string for `string` (not the default), as for `string?`.
   - For non-string types, `""` is a parse error, as today.
   - In the MCP `inputSchema` and the serve OpenAPI request body, a defaulted parameter is not in `required` and carries a JSON Schema `"default"` holding the default value as JSON.
7. **Absence passed through:** a `T?` value passed through several def calls into a defaulted parameter takes that parameter's default at the call that binds it.
8. **Formatter:** emits `name: T = default` and round-trips.
9. **Editor support:** tree-sitter grammar (a corpus test; `no-errors` still passes), Zed highlights, VS Code TextMate grammar, and the plugin fixture `current.jh`.

Acceptance:
- Parser and validator tests:
  - every default form
  - the untyped default error, the `T? = x` error, and a default of the wrong type
  - a non-const name as the default
  - defaulted before required
  - arity with omitted defaults
  - passing `T?` to a defaulted parameter (compiles) and to a required one (still needs `??`)
- Runtime tests: omitted, present, and absent `T?` arguments; a record default; defaults on a named prompt; absence through two def calls.
- Entry tests: `jaiph run` with the argument omitted and with `""`; MCP `tools/call` with the parameter omitted; serve REST with the parameter omitted; MCP `tools/list` and the OpenAPI schema show `"default"` and leave the parameter out of `required`.
- Docs:
  - `docs/language.md`: typed parameters (defaults next to `T?`; when to use which)
  - `docs/grammar.md`: EBNF and the validation catalog (remove the old "parameter default value" E_PARSE)
  - `docs/cli.md`: the entry-argument rule
  - `docs/mcp.md` and `docs/serve.md`: the `"default"` in schemas
  - `docs/jaiph-skill.md`: the mistakes list; run `npm run build` afterwards
  - the design doc
  - CHANGELOG under Unreleased
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh`, and `npm test` in `plugins/vscode`, `plugins/zed`, and `grammars/tree-sitter-jaiph` pass.
