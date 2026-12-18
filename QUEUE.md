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
