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

## No shadowing: a name bound once is never bound again where it is visible #dev-ready

Breaking change, allowed. Within one file a name means one thing wherever it is visible. Reusing a visible name is a name collision, `E_VALIDATE`, with no exceptions. Another file may use the same name; it is reached as `alias.name` through an import, so it never collides.

### Current behavior

Same-scope rebinds and a `for` iterator that reuses a name are already rejected (`cannot rebind immutable name "x"; already bound as … at file.jh:N`, `for loop iterator "x" conflicts with an existing binding`). Everything else shadows silently:

- A `const` (or capture) inside an `if` / `match` arm / loop / `catch` body that reuses a def param or enclosing `const`: the inner binding wins until the block ends.
- A comprehension variable that reuses a visible name: `const x = "outer"` then `[x for x in xs]`.
- A def-local `const`, param, capture, or nested decl that reuses a module-level name (`const who` at top level, `const who` inside a def; a nested `def` named like a module def / script / prompt).
- A nested `def` / `prompt` parameter that reuses an enclosing name.

The validator also gets the types wrong when shadowing happens: a branch-local string `const n` that shadows `const n: number` keeps the number type (`flatTypes` / `flatNumberVars` in `src/transpile/validate-def-scope.ts` never record a string shadow), so this passes validation and logs `{"q":"str"}`:

```
export def main() {
  const n: number = 7
  if n == 7 {
    const n = "str"
    const q: number = n
    const r = { q: q }
    log "${r}"
  }
}
```

### Required behavior

- Every binding form is checked against every name visible at its declaration point. Binding forms: def / prompt params (module-level and nested), `const`, captures, `for` / comprehension / `fold` variables, `catch` / `recover` bindings, nested `def` / `script` / `prompt` names. Visible names: the module's own top-level names (`const`, `def`, `script`, `prompt`, `channel`, import aliases, `type` names) and every enclosing binding up the scope chain.
- A collision is `E_VALIDATE` at the new binding's name: `name "x" is already bound as <kind> at file.jh:N; pick another name`. Reuse the existing `cannot rebind immutable name` message if it reads well; one message for every form.
- Bindings in sibling scopes that never see each other do not collide: two defs may each have `const out`; an `if` arm and its `else` arm may each declare `const msg`; a `const` after a block may reuse a name that was declared only inside that block.
- Self-recursion of a nested `def` still works (its own name is not a collision with itself).
- With shadowing gone, the example above is `E_VALIDATE` at the inner `const n`. Then remove code that existed only to support shadowing and is now dead (shadow-aware lookups, call-site-shadow handling for nested defs, docs sentences about shadowing). Keep the nested-def rule that an enclosing `const` declared after the nested `def` is not visible to it. Let `eslint` `max-lines` caps go down where code is removed; do not raise any cap.
- Fix every `.jh` / `.test.jh` file in the repo that breaks (examples, docs samples, e2e, fixtures, `.jaiph/` libraries) by renaming.

### Acceptance

- Validator tests, one per binding form, each failing without the change: branch `const` vs a param, a `match` arm capture vs an enclosing `const`, a comprehension variable, a `fold` variable, a `catch` binding, a def-local `const` vs a module `const`, a nested `def` named like a module def, a nested def param vs an enclosing `const`, and the typed example above. Plus tests that sibling-scope reuse and nested-def self-recursion still pass.
- docs/language.md: the "Shadowing" row in Nested declarations, the nested `def` / `prompt` rows ("A parameter of the nested def shadows…"), the module-level `const` "A parameter of the same name shadows it" sentence, and the immutability paragraph state the one rule. docs/grammar.md error table lists the collision.
- CHANGELOG Unreleased: a Breaking bullet with the migration (rename the inner binding) and an entry.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.

## A use block builds child environment values from granted keys #dev-ready

Additive. The flat form `use KEY …` stays. A `use { … }` block on a script, an `import script`, or a named prompt (module-level or nested) builds that child's environment. Defs, inline scripts, and anonymous `prompt "…"` steps still have no `use`.

### Current behavior

`use` is a flat list of identifiers (`use GITHUB_TOKEN NPM_TOKEN`). Each name is both the `--env` grant and the variable the child sees. A value cannot be composed, and a long list sits on one line.

A named prompt's `use` keys are copied onto the scrubbed agent environment last, so they override a same-named variable already there, including a backend credential (`applyUseEnv` in `src/runtime/kernel/prompt-backends.ts`). There is no way to set `ANTHROPIC_API_KEY` on one prompt from a different granted key. Every Claude prompt sees the host `ANTHROPIC_API_KEY`.

### Required behavior

On every declaration that already accepts `use` (`script`, `export script`, a nested `script`, `import script`, `prompt`, `export prompt`, a nested `prompt`):

```
use_clause = "use" ( ENV_KEY { ENV_KEY } | use_block ) ;
use_block  = "{" [ use_entry { sep use_entry } [ sep ] ] "}" ;
use_entry  = ENV_KEY | ENV_KEY ":" double_quoted_string ;
sep        = "," | NEWLINE ;
```

The block continues over later lines while `{` is open, the same way a `returns` record does. One spelling per clause: `use KEY { … }` is `E_PARSE`. `use {}` is `E_PARSE`. A duplicate child name in one block is `E_PARSE`. A reserved child name, or a reserved key inside `${env.KEY}`, is `E_ENV_RESERVED`. The flat form is unchanged.

A bare entry is today's pass-through. `GITHUB_TOKEN` means the child sees `GITHUB_TOKEN` and `--env GITHUB_TOKEN` grants it.

A binding sets the child name on the left to the string on the right. The kernel evaluates the string when that child is spawned and writes the result only into that child's environment. The result is not a Jaiph value: a def cannot read it, log it, or pass it on. `${env.KEY}` in a `log`, a prompt body, or any other string is unchanged (it does not become a grant read).

Inside a binding string the only interpolations are:

- `${env.KEY}` reads the grant value of `KEY`. `KEY` is requested, so `jaiph run`, `serve`, and `mcp` preflight requires `--env KEY` and reports `E_ENV_MISSING` naming `KEY`, the same as a bare entry. `KEY` is not copied onto the child unless the block also has a bare `KEY`. There is no fallback to the host environment and no `??` default. `${env.KEY:-x}`, `${env}`, and any other `${…}` shape are `E_PARSE` (`a grant reference is ${env.KEY}`).
- `${Const}` reads a module-level const of that module. A def parameter, a local, or an unknown name is `E_VALIDATE`. The value is the const's text. It is not re-read from the host environment at spawn.

```
script migrate use {
  DATABASE_URL: "postgres://${env.USER}:${env.PASSWORD}@${env.HOST}/${env.DB}"
} = 'psql "$DATABASE_URL" -f migrate.sql'
```

With `--env USER --env PASSWORD --env HOST --env DB`, the `psql` process sees `DATABASE_URL` and does not see `USER`, `PASSWORD`, `HOST`, or `DB`.

The same block on a named prompt is applied after the prompt scrub, through the same last-write as today's `use` grants. A child name that matches a backend credential replaces the automatic credential for that prompt only. Other prompts in the run keep the automatic credential. Source keys are not placed on the agent.

```
prompt work(task) use {
  ANTHROPIC_API_KEY: "${env.ANTHROPIC_API_KEY_WORK}"
} = """
  ${task}
"""

prompt personal(task) use {
  ANTHROPIC_API_KEY: "${env.ANTHROPIC_API_KEY_PERSONAL}"
} = """
  ${task}
"""
```

`--env ANTHROPIC_API_KEY_WORK --env ANTHROPIC_API_KEY_PERSONAL`. `work`'s agent sees the work value as `ANTHROPIC_API_KEY`. `personal`'s agent sees the personal value as `ANTHROPIC_API_KEY`. A third prompt with no `use` still sees the host `ANTHROPIC_API_KEY`. Neither agent sees `ANTHROPIC_API_KEY_WORK` or `ANTHROPIC_API_KEY_PERSONAL`.

A script's `=` and a prompt's body follow the closing `}`. An `import script` may put `returns T` on that same closing line (`} returns types.Usage`).

### Acceptance

- Parser tests, each failing without the change: a multi-line block and a one-line `{ A, B: "…" }` block on a script, an `import script` (with `returns` on the `}` line), a named prompt, and a nested script and nested prompt. Flat `use KEY KEY` still parses. `use {}`, `use KEY { A }`, a duplicate child name, a reserved name, `${env}`, and `${env.KEY:-x}` are `E_PARSE` at the offending token. A def parameter or unknown name in `${…}` is `E_VALIDATE`. `${env.USER}` in a `log` is still not a grant read.
- Runtime tests: the `migrate` script above receives only `DATABASE_URL`, composed from the four grants. Dropping one `--env` is `E_ENV_MISSING` naming that key, before the child starts. A module const in the string is substituted. A bare entry still passes that key through, including next to a binding in the same block.
- Runtime test for the two prompts above: each agent environment has its own `ANTHROPIC_API_KEY` and neither source key; a third prompt with no `use` still receives the host `ANTHROPIC_API_KEY`. An inline script and a def shell line still receive no granted key.
- docs/grammar.md (`use_clause`), docs/language.md (subprocess environment and named prompts), docs/env-vars.md, and docs/script-env.md describe the block, the two interpolations, and the prompt credential override. The VS Code grammar and the Zed queries highlight a key in the block the way they highlight a key in a flat `use`.
- CHANGELOG Unreleased: an additive bullet with the `migrate` shape and the two-account prompt shape.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
