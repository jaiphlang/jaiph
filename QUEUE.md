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

## Security: `jaiph init` must not write through symlinks or take SKILL.md text from the checkout #dev-ready #in-progress

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, medium. Reproduced in a sandbox.

### Problem

A repository can commit `.jaiph/SKILL.md` as a symlink to a file outside the checkout, plus its own `docs/jaiph-skill.md`. When someone clones it and runs `jaiph init` in the checkout, the file outside the checkout is overwritten with the repository's text and init prints `Wrote .jaiph/SKILL.md from installation`. Dangling symlinks at `.jaiph/.gitignore` or `.jaiph/bootstrap.jh` create files outside the workspace (bootstrap with mode 0755), and a symlinked `.jaiph` directory receives all three files.

Two gaps combine:

1. `runInit` (`src/cli/commands/init.ts`, roughly lines 45-104) tests targets with `existsSync` and writes with `writeFileSync`. It never uses `lstat` or `O_NOFOLLOW` and never checks that `.jaiph` is a real directory inside the workspace.
2. `resolveInstalledSkillPath` (`src/cli/shared/paths.ts`, roughly lines 109-130) lists `<cwd>/docs/jaiph-skill.md` before the embedded copy. The npm package ships only `dist/src/`, so in a released install the cwd file wins whenever it exists.

### Required behavior

- The SKILL.md body comes only from `JAIPH_SKILL_PATH`, the install tree, or the embedded copy. Remove the current-directory candidate.
- `.jaiph` must be a real directory: check with `lstat` before and after `mkdir`. If it is a symlink (to a directory or dangling), init fails with a clear error and writes nothing.
- Refuse any existing target (`SKILL.md`, `.gitignore`, `bootstrap.jh`) that is not a regular file. Create or truncate with `O_NOFOLLOW` (`fs.openSync` with `fs.constants.O_NOFOLLOW`).
- An existing `bootstrap.jh` that is a regular file equal to the template is still made executable, via `fchmod` on a descriptor opened with `O_NOFOLLOW`, not a path `chmod`.
- Existing behavior is otherwise unchanged: init still refuses to overwrite `.gitignore` and `bootstrap.jh` when they differ from the template, and still rewrites SKILL.md.

### Acceptance criteria

- Unit or integration tests, each failing on the current code:
  - `.jaiph/SKILL.md` is a symlink to a file outside the workspace: init fails (non-zero exit) and the outside file is unchanged.
  - `.jaiph/.gitignore` and `.jaiph/bootstrap.jh` are dangling symlinks pointing outside: init fails and no file is created at the link targets.
  - `.jaiph` is a symlink to an outside directory, and separately a dangling symlink: init fails and nothing is written outside.
  - A `docs/jaiph-skill.md` in the current directory with marker text: the written `.jaiph/SKILL.md` does not contain the marker.
- Existing init tests and `e2e/tests/00_install_and_init.sh` still pass.
- `docs/cli.md` (the `jaiph init` section) and `docs/env-vars.md` (`JAIPH_SKILL_PATH` row) describe the new lookup order with no cwd candidate.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Serve: `GET /usage` and `jaiph usage --json` report the credential's usage #dev-ready

Context: Jaiph Factory runs one `jaiph serve` worker per agent credential and needs each worker to report that credential's plan usage, so the capacity check no longer needs a `claude` login on the host (design: `docs/credentials.md` in the jaiph-factory repository). Today the factory parses `claude -p "/usage"` itself, in its workflow `flows/lib/usage.jh`.

### Problem

Jaiph reads no usage or quota for any backend. A program that wants to know whether its credential has room must run backend commands itself and parse their text.

### Required behavior

- `jaiph usage --json [--backend claude|cursor|codex]` prints one JSON object for the credential the process runs with: `{backend, logged_in, quota: {session, week}, resets_at, error}`. `quota` values are percent used, `null` when the backend does not report them.
  - claude with a stored login (`~/.claude` or `CLAUDE_CONFIG_DIR`): runs `claude -p "/usage"` and parses "Current session: N% used", "Current week (all models)" and the session reset time.
  - claude with `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`: a `setup-token` token cannot read plan usage, so report `logged_in` from whether the credential authenticates, and `quota` as nulls.
  - cursor: `logged_in` from `cursor-agent models` succeeding; `quota` nulls unless `cursor-agent` reports usage.
  - codex: `logged_in` from one `GET /v1/models` with the key; `quota` nulls.
- `jaiph serve` exposes the same object at `GET /usage`, for the backend set in the served module's entry config or the `backend` query parameter. It needs the serve token like every other route, appears in the OpenAPI document, and never returns a credential value or the name of the variable that holds it.
- The command has a timeout (120s for claude, 60s for the others) and reports a timeout as `logged_in: false` with `error`.

### Acceptance criteria

- Tests with fake `claude` and `cursor-agent` commands and a fake models endpoint cover each backend's logged-in, logged-out and timeout cases, for both the CLI and `GET /usage`.
- A test checks that no credential value appears in the response, even when the backend's output contains it.
- `docs/cli.md` and `docs/serve.md` document the command and the route.
- CHANGELOG entry under `# Unreleased`.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Journal: record tokens and cost on `PROMPT_END` #dev-ready

Context: Jaiph Factory wants spend per agent credential in tokens and money, not only minutes (design: `docs/credentials.md` in the jaiph-factory repository).

### Problem

Claude's terminal `result` event carries `usage` and `total_cost_usd`, and Chat Completions responses carry `usage`, but Jaiph ignores both (`src/runtime/kernel/stream-parser.ts` around 203-220, `prompt-codex.ts`). `PROMPT_END` has only `backend`, `model`, `model_reason`, `status` and `preview` (`runtime-event-emitter.ts` around 165-190).

### Required behavior

- `PROMPT_END` gains `usage: {input_tokens, output_tokens, cache_read_tokens, cache_write_tokens}` and `cost_usd`, each present only when the backend reported it.
- claude: taken from the `result` event. codex: from the response's `usage`, no cost. cursor: whatever its stream reports, or nothing.
- A prompt that is retried records the usage of each attempt, and the final event carries the sum.
- Nothing about a prompt's answer or status changes.

### Acceptance criteria

- Tests with recorded claude stream output and a fake Chat Completions response check the fields on `PROMPT_END`, and that they are absent when the backend reports nothing.
- The journal event reference documents the fields.
- CHANGELOG entry under `# Unreleased`.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
