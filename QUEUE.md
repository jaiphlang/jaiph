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

## Security: send anti-framing headers on `/docs` and `/openapi.json` in `jaiph serve` #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), hardening from an open lead. Browser behavior could not be tested, but the headers are cheap and the docs promise this protection.

### Problem

`jaiph serve` returns `/docs`, its two embedded Swagger UI assets, and `/openapi.json` (`src/cli/serve/routes-open.ts`) with no `X-Frame-Options` and no `Content-Security-Policy: frame-ancestors`. A page on another site may be able to frame `/docs`. Inside the frame, Swagger UI runs on the server's own origin, so its requests pass the Origin guard. In the default open loopback mode, three clicks (operation row, "Try it out", "Execute") would start a run of an exposed def with its schema-example arguments. `docs/cli.md` and `docs/serve.md` say a page on another origin cannot start a run.

### Required behavior

- Every response from `/docs`, the Swagger UI asset routes, and `/openapi.json` carries `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- Add `X-Content-Type-Options: nosniff` to the same responses.
- No change to other routes, and Swagger UI still loads and works when opened directly.

### Acceptance criteria

- A serve test asserting the three headers on `GET /docs`, each Swagger UI asset route, and `GET /openapi.json`. Fails on the current code.
- Existing serve docs tests pass.
- `docs/serve.md` mentions that the docs pages refuse to be framed.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `npm run arch:check` pass.
