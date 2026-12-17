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

## Add env { } for scripts and named prompts; keep use #dev-ready

Additive. `use KEY …` stays valid and means what it means today. Do not remove it, do not rewrite it, and do not edit any file under `.jaiph/`. Programs there still say `use`, and the engineer loop reinstalls Jaiph before each task and is not allowed to rework `.jaiph`.

`env { … }` is a second spelling of the same clause, on a script, an `import script`, or a named prompt (module-level or nested). Defs, inline scripts, and anonymous `prompt "…"` steps still have no clause. The operator grant stays `--env`. A shebang (`#!/usr/bin/env jaiph`) is not the clause.

### Current behavior

`use` is a flat list of identifiers (`use GITHUB_TOKEN NPM_TOKEN`). Each name is both the `--env` grant and the variable the child sees. A value cannot be composed. `use` is reserved.

A named prompt's `use` keys are copied onto the scrubbed agent environment last, so they override a same-named variable already there, including a backend credential (`applyUseEnv` in `src/runtime/kernel/prompt-backends.ts`). There is no way to set `ANTHROPIC_API_KEY` on one prompt from a different granted key. Every Claude prompt sees the host `ANTHROPIC_API_KEY`.

VS Code highlights a flat `use` via TextMate (`plugins/vscode/syntaxes/jaiph.tmLanguage.json`). Zed highlights it via the tree-sitter grammar (`grammars/tree-sitter-jaiph/grammar.js`, `plugins/zed/languages/jaiph/highlights.scm`). Neither accepts an `env { … }` block.

### Required behavior

`use KEY …` parses, grants, formats, and highlights exactly as it does now, on scripts and on named prompts.

`env` is also reserved. It cannot be a script name, an alias, a def name, or a const name. On every declaration that accepts `use` today (`script`, `export script`, a nested `script`, `import script`, `prompt`, `export prompt`, a nested `prompt`):

```
env_clause = "env" env_block ;
env_block  = "{" [ env_entry { sep env_entry } [ sep ] ] "}" ;
env_entry  = ENV_KEY | ENV_KEY ":" env_value ;
env_value  = double_quoted_string | value_path ;
value_path = IDENT { "." IDENT } ;
sep        = "," | NEWLINE ;
```

The block continues over later lines while `{` is open, the same way a `returns` record does. `env {}` and `env KEY` (no braces) are `E_PARSE` (`host keys go in an env block: env { KEY }`). A duplicate child name in one block is `E_PARSE`. A reserved child name, or a reserved key inside `${host.KEY}`, is `E_ENV_RESERVED`. `use` followed by `{` is `E_PARSE`; the flat `use` list is the only `use` spelling.

A bare entry is a pass-through. `GITHUB_TOKEN` means the child sees `GITHUB_TOKEN` and `--env GITHUB_TOKEN` grants it.

A binding sets the child name on the left to a value on the right. The kernel evaluates it when that child is spawned and writes the result only into that child's environment. The result is not a Jaiph value. `host.KEY` and `${host.KEY}` outside an `env` binding are not a grant read.

A path whose first name is `host` is a grant: `DATABASE_URL: host.DB_URL` copies the grant `DB_URL` into `DATABASE_URL`, the same as `DATABASE_URL: "${host.DB_URL}"`. `host` is not a const. `host` with no `.KEY`, `host.KEY.MORE`, and `env.KEY` are `E_PARSE`.

Any other path is resolved the same way as a name in that position. It must already be declared: a module `const` only after its declaration, and a `const` inside a def only when that `const` is declared before the nested script or prompt. A const is not imported, so `lib.name` is `E_VALIDATE`. The path may be that const, a field of one, or the builtin `module` record (`module.name`, `module.version`, `module.description`). `PGHOST: db.host` reads the `host` field of the module const `db`. The same path works inside a binding string as `${db.host}`. A def parameter or a local is `E_VALIDATE`. An unknown name or field is `E_VALIDATE`. The value must be a string, number, or boolean; a number or boolean is its canonical text (`3`, `true`). A record, an array, or an absent optional is `E_VALIDATE` (`env value must be a string, number, or boolean`). It is not re-read from the host environment.

Inside a binding string the only interpolations are:

- `${host.KEY}` reads the grant value of `KEY`. `KEY` is requested, so `jaiph run`, `serve`, and `mcp` preflight requires `--env KEY` and reports `E_ENV_MISSING` naming `KEY`. `jaiph test` does not preflight, the same as `use` today: with `--env` the key is injected, and without it the key is absent. `KEY` is not copied onto the child unless the block also has a bare `KEY`. There is no fallback to the host environment and no `??` default. `${host.KEY:-x}`, `${host}`, and `${env.KEY}` are `E_PARSE`.
- `${name}` and `${name.field}` read a module const or a field of one, with the same rules as the bare path.

```
script migrate env {
  DATABASE_URL: "postgres://${host.USER}:${host.PASSWORD}@${host.HOST}/${host.DB}"
} = 'psql "$DATABASE_URL" -f migrate.sql'

script connect env {
  DATABASE_URL: host.DB_URL
} = 'psql "$DATABASE_URL"'

const db = { name: "app", host: "localhost" }

script from_const env {
  PGHOST: db.host
  PGDATABASE: db.name
  DATABASE_URL: "postgres://${db.host}/${db.name}"
} = 'psql "$DATABASE_URL"'

prompt analyze(log) env { GITHUB_TOKEN } = """
  ${log}
"""

prompt work(task) env {
  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_WORK}"
} = """
  ${task}
"""

prompt personal(task) env {
  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_PERSONAL}"
} = """
  ${task}
"""
```

With `--env USER --env PASSWORD --env HOST --env DB`, the `psql` process sees `DATABASE_URL` and does not see the four source keys. `analyze` sees `GITHUB_TOKEN`. `work` and `personal` each replace that prompt's automatic `ANTHROPIC_API_KEY` and do not see the source key. A prompt with no clause still sees the host `ANTHROPIC_API_KEY`. A nested `prompt` takes the same block. An anonymous `prompt "…"` cannot.

A script's `=` and a prompt's body follow the closing `}`. An `import script` may put `returns T` on that same closing line. The formatter emits `env { KEY }` on the declaration line for a single bare key, and one entry per line otherwise. It must not rewrite a flat `use` list into `env { }`.

VS Code and Zed both support the block before this task is done. The TextMate grammar, the tree-sitter grammar, and the Zed highlight queries color `env` and a key in the block the way they color `use` and its keys, and they still color a flat `use`. `host.KEY` and `${host.KEY}` in a binding are highlighted as grant references. Plugin tests cover a script and a named prompt.

### Acceptance

- Parser and runtime tests for the `migrate` script, the `connect` script (`DATABASE_URL: host.DB_URL` receives only `DATABASE_URL` from `--env DB_URL`), the `from_const` script (`PGHOST` is `localhost`, `PGDATABASE` is `app`, `DATABASE_URL` is `postgres://localhost/app`, and no grant is required), `analyze`, and the two account prompts, each failing without the change. `ANTHROPIC_API_KEY: host.ANTHROPIC_API_KEY_WORK` on a named prompt does the same rename. Flat `use GITHUB_TOKEN NPM_TOKEN` on a script and on a named prompt still parses, grants, and runs. `env {}`, `env KEY`, `use { KEY }`, a duplicate child name, a reserved name, `${host}`, `${host.KEY:-x}`, and `${env.KEY}` are `E_PARSE`. A def parameter in `${…}` is `E_VALIDATE`. A const declared after the clause, and `lib.name` from another module, are `E_VALIDATE`. `${host.USER}` in a `log` is not a grant read. A shebang is unchanged.
- Dropping one `--env` named by a bare entry, by `host.KEY`, or by `${host.KEY}` is `E_ENV_MISSING` before the child starts. An inline script and a def shell line still receive no granted key.
- No file under `.jaiph/` is modified. A file that still says `use KEY` compiles.
- docs/grammar.md, docs/language.md, docs/env-vars.md, docs/script-env.md, and docs/configuration.md document `env { }`, `host.KEY`, `${host.KEY}`, and a const or record field (`PGHOST: db.host`, `${db.host}`), and still document `use KEY`.
- `plugins/vscode` grammar tests and `plugins/zed` highlight tests cover `env { }` on a script and on a named prompt, and still cover flat `use`. The tree-sitter grammar parses the block.
- CHANGELOG Unreleased: an additive bullet. `use` is not listed as removed.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.

## Go to declaration for scripts, prompts, defs, consts, types, and imports #dev-ready

Clicking a name opens the declaration the compiler resolves at that spot. Do not implement this while any earlier task is still open. `env { }` already parses, and `use KEY …` is still valid. Do not remove `use`, and do not edit any file under `.jaiph/`.

### Current behavior

VS Code highlights, shows `jaiph compile` diagnostics, formats with `jaiph format`, and previews `jaiph graph` (`plugins/vscode`). It registers no definition provider. Zed highlights through tree-sitter (`plugins/zed`, `grammars/tree-sitter-jaiph`) and has a graph task. It has no language server. Zed's go-to-definition is a language server, not a tree-sitter query. Neither editor jumps.

### Required behavior

One resolver, next to the compiler. Both editors call it. Do not copy the resolution into each plugin.

The click target is the declaration that name resolves to under the ordinary reference rules. The cursor is on the name, not the keyword. A click on the declaration's own name stays there. A click in a comment, a script body, or on a keyword does not jump. A parameter, a local `const`, a nested `script`, and a nested `prompt` jump to that binding when it is the name in scope.

Same file:

- A call to a script jumps to that `script`, `export script`, or nested `script`.
- A call to a named prompt jumps to that `prompt`, `export prompt`, or nested `prompt`.
- A call to a def jumps to that `def`, `export def`, or nested `def`.
- A const reference jumps to that `const`. `${name}` and `name.field` land on `const name`. The field is not a declaration.
- A type reference (`returns Review`, a parameter type, `type Alias = Review`) jumps to that `type`.

Imports use the compiler's path rules. `import "path" as alias` is relative first, appends `.jh` unless the path already ends in `.jh`, then `<workspace>/.jaiph/libs/<lib>/…` when the path contains `/`. `import script "path" as name` is relative only and does not append `.jh`.

- The path string of either import opens that file. A missing file does not jump.
- A use of an `import script` alias opens that same script file.
- `alias.name` opens `name` in the imported module when `name` is an exported def, script, prompt, or type.
- A const is not exported, so `alias.const` does not jump.
- A bare module alias opens the imported file.

An env key is not a declaration. `use GITHUB_TOKEN`, a key in `env { GITHUB_TOKEN }`, `host.KEY`, and `${host.KEY}` do not jump. `db` in `PGHOST: db.host` and in `${db.host}` still jumps to `const db`.

VS Code registers a definition provider for `jaiph` and calls the same `jaiph` binary diagnostics already use (`compilerPath`, default `jaiph`). Zed's extension starts a language server (`language_server_command` in `plugins/zed`) that answers `textDocument/definition` and nothing else. No completion, hover, rename, or a second diagnostics channel.

### Acceptance

- Resolver tests, each failing without the change: a script call, a named prompt call, a def call, `${db.host}` landing on `const db`, a `returns Review` type, an `import` path (relative and `.jaiph/libs`), an `import script` path, a use of that script alias, `alias.name` for an exported def and an exported type, a parameter, a missing import (no location), `alias.const` (no location), and `use GITHUB_TOKEN` / `env { GITHUB_TOKEN }` (no location).
- A VS Code test calls the definition provider and gets those locations. A Zed test sends `textDocument/definition` to the server and gets those locations. The Zed test does not launch Zed.
- plugins/vscode/README.md and plugins/zed/README.md document the jump.
- CHANGELOG Unreleased: an additive bullet. `use` is not listed as removed.
- No file under `.jaiph/` is modified.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass. `npm test` in `plugins/vscode` and `plugins/zed` passes.

## Remove use; env { } is the only host-key clause #dev-ready

Breaking change. This is the last task. Do not implement it while any earlier task is still open, and do not start it if `env { … }` does not already parse on a script and on a named prompt. The loop takes the first `#dev-ready` task, so this one runs after the others. Removing `use` earlier breaks `.jaiph`, and this task must not edit `.jaiph/`. The engineer loop reinstalls Jaiph before each task and is not allowed to rework those files. After this task, programs under `.jaiph/` that still say `use` will not parse. That is accepted for the workflows themselves, because nothing in the loop runs after this task. The checks inside this task still have to pass, so the e2e tests that execute those files are updated below. The repository files under `.jaiph/` stay as they are.

### Current behavior

Two spellings request host keys. `use KEY …` is a flat identifier list. `env { … }` is a block: a bare key passes that grant through, and `NAME: "…${host.KEY}…"` builds a child value from grants and module consts. Both work on a script, an `import script`, and a named prompt (module-level or nested). Defs, inline scripts, and anonymous prompts have neither. The operator grant is `--env`. VS Code and Zed highlight both spellings.

### Required behavior

`use` is no longer a keyword and no longer a clause. `use KEY …` and `use { … }` are `E_PARSE` at `use` (`host keys go in an env block: env { KEY }`). `env KEY` without braces stays `E_PARSE`.

The only clause is:

```
env_clause = "env" "{" [ env_entry { sep env_entry } [ sep ] ] "}" ;
env_entry  = ENV_KEY | ENV_KEY ":" ( double_quoted_string | value_path ) ;
value_path = IDENT { "." IDENT } ;
sep        = "," | NEWLINE ;
```

Behavior of `env { }` is unchanged: bare key passes the grant through, `host.KEY` and `${host.KEY}` read a grant and request `--env KEY`, a module const or a field of one (`PGHOST: db.host`, `${db.host}`) supplies its text when that name is already in scope under the ordinary reference rules (a module `const` declared earlier, or a def-local `const` declared before the nested script or prompt; a const from another module is `E_VALIDATE`), the result is written only onto that child, and a named prompt's block still overrides that prompt's backend credential. `DATABASE_URL: host.DB_URL` still copies the `DB_URL` grant into `DATABASE_URL`. A shebang is not the clause.

Migrate every `.jh` file outside `.jaiph/` that writes `use KEY`: examples, docs samples, e2e, fixtures, and plugin fixtures. `script release use GITHUB_TOKEN = …` becomes `script release env { GITHUB_TOKEN } = …`. `prompt analyze(log) use GITHUB_TOKEN = …` becomes `prompt analyze(log) env { GITHUB_TOKEN } = …`. Do not modify any file under `.jaiph/`.

`jaiph format` prints `env { KEY }` on the declaration line for one bare key, and one entry per line otherwise. Entries inside the block are separated by a comma or a newline, so `env { KEY KEY }` is `E_PARSE`. It accepts a flat `use KEY …` list and rewrites it to that block, then exits 0. That rewrite is how `.jh` files outside `.jaiph/` are migrated: run `jaiph format` on them, or edit them to the same text. Formatting an `env` block is idempotent. `jaiph compile`, `run`, `serve`, `mcp`, and `test` reject `use` with `E_PARSE`. `jaiph format --check` fails on a file that still says `use`, because the canonical text is the block. `jaiph format` still fails on any other parse error. It does not reflow a `returns` type. A `returns` clause stays as it is today: the type on one line via `printType`, or on the next line when the source already puts it there. Do not change that.

VS Code document format already runs `jaiph format`. It must format `env { }` and must leave a `returns` type where it was. Zed has no formatter. Add one that runs `jaiph format` and applies the same result. Do not run the formatter on `.jaiph/`.

VS Code and Zed drop `use` as the clause keyword. A key inside `env { }` stays highlighted. Plugin tests that used flat `use` expect `env { }` instead, and a leftover `use KEY` is not highlighted as a clause.

### Acceptance

- `use GITHUB_TOKEN` on a script and `prompt analyze(log) use GITHUB_TOKEN` are `E_PARSE`. `env { GITHUB_TOKEN }`, `DATABASE_URL: host.DB_URL`, and a binding `${host.KEY}` on a script and on a named prompt still grant and run as before.
- A search of the repo outside `.jaiph/` finds no `use KEY` clause. `git diff` shows no change under `.jaiph/`.
- docs no longer document `use KEY`. CHANGELOG Unreleased: a Breaking bullet with the migration.
- A format test: `use GITHUB_TOKEN NPM_TOKEN` becomes an `env` block with one key per line, and `jaiph compile` of that same `use` text is `E_PARSE`. A `returns { … }` type is byte-identical to today's formatter output. VS Code's format provider and the new Zed formatter both produce that output.
- `e2e/tests/156_repo_workflows_check.sh` no longer format-checks, compiles, or tests files under `.jaiph/`. `format --check` would fail because those files stay on `use` and must not be rewritten, and `compile` / `test` would fail because `use` is `E_PARSE`. `e2e/tests/169_usage_lib.sh` and `e2e/tests/154_gh_actions_missing_logs.sh` copy repository programs that still contain `use` (`usage.jh`, `usage.test.jh`, `gh_actions.jh`) and then run `jaiph`. Rewrite `use KEY …` to the `env` block `jaiph format` would emit, in the temporary copy only, before invoking `jaiph`. Running `jaiph format` on that copy is allowed. An ungranted key in 169 is still `E_ENV_MISSING` and still names the script and the key.
- VS Code grammar tests and Zed highlight tests cover `env { }` on a script and a named prompt and do not treat `use` as the clause keyword.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
