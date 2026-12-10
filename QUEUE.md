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

## Security: `jaiph init` must not write through symlinks or take SKILL.md text from the checkout #dev-ready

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

## Security: `jaiph install` must refuse a symlinked `.jaiph`, `.jaiph/libs`, or `libs.lock` #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, medium. Reproduced in a sandbox.

### Problem

A repository can commit `.jaiph/libs` as a symlink to a directory outside the checkout. When someone clones it and runs `jaiph install`, each commit-pinned lock entry is cloned into the link target. With `--force`, an existing directory of the same name at the target is deleted first. A `.jaiph/libs.lock` committed as a dangling symlink is written through on a named install (`jaiph install <url>`), creating a lock-shaped JSON file at the link target.

Containment today is lexical only: `buildLibDir` in `src/cli/commands/install-validate.ts` checks a name regex and `dirname(join(libsDir, name)) === libsDir`. `runInstall` in `src/cli/commands/install.ts` builds `libsDir` and `lockPath` with `join()`. `mkdirSync`, `existsSync`, `rmSync`, `git clone` (`gitCloneRunner`), and `writeFileSync` all follow a symlink at `.jaiph`, `.jaiph/libs`, or `.jaiph/libs.lock`. The source comments already state the intended invariant: a crafted lock entry can never remove or clone into a path outside `.jaiph/libs/`.

### Required behavior

- Before reading the lockfile or touching any library directory, `runInstall` requires that `.jaiph` and `.jaiph/libs` (when they exist) are real directories (`lstat`, not symlinks), and that `realpath(libsDir)` equals `realpath(workspaceRoot)/.jaiph/libs`. Otherwise it fails with a clear error and does nothing.
- A `libs.lock` that is a symlink is refused (fail before any write).
- The lockfile is written to a temp file in the same directory and then renamed over `libs.lock`.

### Acceptance criteria

- Tests, each failing on the current code:
  - `.jaiph/libs` is a symlink to an outside directory: restore (`jaiph install`) fails, nothing is cloned there, and an existing directory there survives `jaiph install --force`.
  - `.jaiph` itself is a symlink to an outside directory: install fails with no clone.
  - `.jaiph/libs.lock` is a dangling symlink: `jaiph install <local file:// repo>` fails and no file is created at the link target.
- Existing install tests and `e2e/tests/124_install_command.sh` still pass.
- `docs/cli.md` (the `jaiph install` section) states that a symlinked `.jaiph`, `.jaiph/libs`, or `libs.lock` is refused.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Security: workspace detection must skip an ancestor marker owned by another user #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, medium. Reproduced in a sandbox with a modelled second user.

### Problem

Without `--workspace`, `detectWorkspaceRoot` (`src/cli/shared/paths.ts`, roughly lines 78-107) walks up from the start directory and returns the first ancestor containing `.jaiph` or `.git`. It only checks that the marker exists, never who owns it. On a multi-user host, another unprivileged user who can create an entry in a shared ancestor (for example `/Users/Shared` on macOS, `/dev/shm`, or a group-writable projects root) can plant `.jaiph` there. If the operator's project has no `.jaiph` or `.git` of its own, that ancestor becomes the operator's workspace:

- Bare `jaiph test` (`src/cli/commands/test.ts:48-49`) runs every `*.test.jh` under the planted root, including another user's files, as the operator.
- An import that does not resolve next to the entry file falls back to `<root>/.jaiph/libs` (`src/transpile/resolve.ts`) and loads the planted library.
- Scripts run with `cwd` and `JAIPH_WORKSPACE` set to the planted root. `jaiph install` uses the planted lockfile and libs directory. Project hooks are read from the planted root.

The existing guards (`skipWorkspaceMarkerOnSharedTmpRoot`, `skipStrayWorkspaceMarkerUnderMacOsTempTree`) cover only `/tmp`, `/private/tmp`, `/var/tmp`, and the macOS `var/folders` tree. `jaiph test` and `jaiph install` have no `--workspace` flag.

### Required behavior

- The start directory itself is always acceptable as the workspace, whoever owns it.
- A strict ancestor is accepted only when both that directory and its marker entry (`.jaiph` or `.git`) are owned by the current effective user (`process.geteuid()`) or by root (uid 0). Otherwise skip it, keep walking, and print one notice to stderr naming the skipped path and suggesting `--workspace`.
- On win32, where `stat` has no meaningful owner, never auto-select a drive root (`C:\`) as the workspace. Keep the rest of the win32 walk as it is today.
- Put the ownership lookup behind a small seam (an injectable `stat`/`geteuid` pair or equivalent) so tests can simulate another uid without root.
- Add `--workspace <dir>` to `jaiph test` and `jaiph install`, with the same meaning as for `jaiph run`.

### Acceptance criteria

- Unit tests for `detectWorkspaceRoot`, each failing on the current code:
  - An ancestor holding `.jaiph` that the seam reports as owned by a different non-root uid is skipped; the result is the start directory (or a nearer owned ancestor).
  - The same ancestor reported as owned by root or by the current uid is accepted (no behavior change).
  - A notice naming the skipped path is printed once.
- An integration or e2e test: a marker-less project below an ancestor that holds `.jaiph` plus a sibling `evil.test.jh`, with the ancestor's owner simulated as another uid through the seam. Bare `jaiph test` in the project does not run `evil.test.jh`.
- Tests for `jaiph test --workspace <dir>` and `jaiph install --workspace <dir>`.
- `docs/cli.md` documents the ownership rule (in the workspace-detection text) and the new `--workspace` flags. If any new `JAIPH_*` variable is introduced, it has a row in `docs/env-vars.md` (a parity test enforces this).
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Security: `POST /mcp` must authorize on the same parsed message the MCP engine runs #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox.

### Problem

In `jaiph serve`, `handleMcp` (`src/cli/serve/routes-mcp.ts`) decides the required capability from `safeJsonObject(req.body)`, a plain `JSON.parse` of the untrimmed body. It then passes the raw body to `McpServer.handleLine` (`src/cli/shared/mcp-server.ts`), which runs `JSON.parse(line.trim())`. `String.prototype.trim()` strips characters that `JSON.parse` rejects as whitespace, such as U+FEFF (BOM), U+00A0, U+000B, and U+2028. So a body prefixed with a BOM fails the route's parse, the route sees no method and requires no capability, and the engine still parses and runs the message. `handleToolsList` has no capability check of its own.

Observed: an OIDC token with no `jaiph:inspect` scope got the full `tools/list` (names, descriptions, input schemas) when the body had a BOM prefix or a U+00A0 suffix. The plain body correctly got JSON-RPC error `-32003`. `tools/call` is not affected because `callToolAsRun` re-checks `invoke`. Static-token and open modes are not affected (their single principal has every capability).

### Required behavior

- `handleMcp` trims the body once, parses it once, and if the result is not a JSON object, answers with a JSON-RPC parse error without calling the engine.
- The capability decision and the engine use exactly the same trimmed text, in both the JSON and the SSE response paths.
- Defense in depth: add an `inspect` flag to `McpHttpScope`, and have the engine refuse `tools/list` with `-32003` when the HTTP scope says the principal lacks it, mirroring the `invoke` re-check in `callToolAsRun`. Stdio calls pass no scope and are unaffected.

### Acceptance criteria

- Serve tests with an OIDC principal that has no `jaiph:inspect`, each failing on the current code: `tools/list` with a U+FEFF prefix, and with a U+00A0 suffix, returns `-32003` or a parse error and never a `tools` array.
- A test that a principal with `jaiph:inspect` still gets `tools/list` with a BOM-prefixed body (trim behaves as before for allowed callers).
- An engine-level test: `tools/list` with an HTTP scope lacking `inspect` is refused; with no scope (stdio) it succeeds.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `npm run arch:check` pass.

## Security: SSE mode of `GET /runs/{id}/events` must verify the run journal #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox.

### Problem

`handleRunEvents` (`src/cli/serve/routes-runfiles.ts`, roughly lines 43-79) calls `verifyRunJournal` only when the client did not ask for SSE. With `Accept: text/event-stream`, `streamRunEventsSse` (`src/cli/serve/runfiles.ts`, roughly lines 282-325) replays the journal with no verification, and ends with a clean `event: end`. Observed: for one tampered finished run, the snapshot returned `409 E_TAMPERED`, while the same request in SSE mode returned 200 with the forged line and a clean end event.

`docs/architecture.md` (Run journal integrity), `docs/artifacts.md`, and the doc comment on `verifyRunJournal` (`src/runtime/kernel/emit.ts`) say every read boundary hard-fails on a keyed journal that does not verify, and name this route without a mode exception.

### Required behavior

- If the run is already terminal when the SSE request arrives, call `verifyRunJournal` first and return `409 E_TAMPERED` exactly as the snapshot path does.
- For a run followed live, call `verifyRunJournal` when the registry reports it terminal (the key is persisted by then). On failure, write `event: error` with code `E_TAMPERED` instead of `event: end`.
- Live-follow limit: a step can append a forged line during the run and truncate it away before the run ends, so the finished file verifies although the stream delivered the forged line. Close this too: keep a running SHA-256 over the bytes the follower delivered and, at terminal, compare it with the digest of the verified journal; write `event: error` (`E_TAMPERED`) on mismatch.
- Update `docs/cli.md` (events route) so both modes are described as verified, consistent with `docs/architecture.md`.

### Acceptance criteria

- Server tests, each failing on the current code:
  - A finished keyed run whose journal is tampered: the SSE request returns 409 `E_TAMPERED` and no journal lines.
  - A run followed live whose journal is tampered before it finishes: the stream ends with `event: error` carrying `E_TAMPERED`, not `event: end`.
  - A run followed live where a line is appended and then truncated away before the run ends: the stream ends with `event: error`, not `event: end`.
- An untampered run still streams and ends with `event: end` in both cases (existing tests keep passing).
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `npm run arch:check` pass.

## Security: a failed workflow leader spawn must not crash `jaiph serve` or leave temp files #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b). Two confirmed findings in the same function: low (crash) and informational (leftover files). Both reproduced in a sandbox.

### Problem

`launchHostRun` (`src/cli/shared/host-run.ts`, roughly lines 111-142) spawns the workflow leader and hands the child to `waitForRunExit` (`src/cli/shared/lifecycle.ts`, around line 176), which listens for `exit` and `close` but not `error`. `armRunTimeout` adds only an `exit` listener, and the output collector (`src/cli/shared/workflow-call-exec.ts`) listens only on stdout and stderr. Nothing in `src/cli` installs an `uncaughtException` handler. When spawn fails asynchronously (observed: `spawn EMFILE` with the descriptor limit nearly used up), the `error` event is unhandled and the whole `jaiph serve` process exits with code 1, taking every other caller's runs with it. Other spawn sites already handle `error`: `hooks.ts`, `script-process.ts`, `prompt-backends.ts`, `install.ts`.

Separately, `launchHostRun` writes the chain-key file and the `--env` grant file (0600, in `jaiph-chain-*` / `jaiph-grant-*` temp directories) before spawning, and removes them only in the continuation of `waitForRunExit`. A synchronous throw from `spawn` skips that cleanup. Observed: each request whose argument contained a NUL byte, or was over the OS argument size, left one chain-key file and one grant file behind, still present after the server exited. `validateToolArgs` (`src/cli/shared/tool-args.ts`) accepts any string for an untyped parameter, so such values reach the spawn.

### Required behavior

- An `error` event on the leader is a terminal run result. The run settles as failed, carrying the spawn error message (for example `spawn EMFILE`) into the result text, so `RunRegistry` finalizes it with an error and the server keeps serving.
- An `error` listener stays attached after the run settles, so a late `error` is absorbed and logged, not thrown.
- The spawn in `launchHostRun` is wrapped so that a synchronous throw removes the grant and chain-key directories and then rethrows.
- `validateToolArgs` rejects argument values that cannot be passed in argv: any value containing a NUL byte, and any value longer than a documented per-argument limit (choose a limit safely under Linux's 128 KiB `MAX_ARG_STRLEN`, and document it). REST answers 400, MCP answers a tool error, both before any temp file is written.

### Acceptance criteria

- Tests, each failing on the current code:
  - A leader spawn that emits `error` (inject a fake spawn): the run is reported failed with the error message in its result, and the server process is still alive and serves a following request.
  - A spawn that throws synchronously: afterwards no `jaiph-grant-*` or `jaiph-chain-*` entry created by that run remains in the temp directory.
  - `POST /{def}` with an argument containing `\u0000` returns 400 and creates no temp file; the same through MCP `tools/call` returns a tool error.
  - An argument over the documented limit is rejected the same way.
- `docs/serve.md` or `docs/cli.md` documents the per-argument limit and the NUL rejection.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `npm run arch:check` pass.

## Security: redact credentials before truncating journal previews and excerpts #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox.

### Problem

The runtime shortens text before it redacts it. `node-workflow-runtime.ts` builds the prompt preview with `promptText.slice(0, 120)` (or `readFilePreview(path, 120)`, around line 2770) and step excerpts with `readFilePreview(outFile, MAX_EMBED)` / `slice(0, MAX_EMBED)` (around lines 3240-3241 and 3270). `RuntimeEventEmitter.emitPromptEvent` and `emitStep` (`src/runtime/kernel/runtime-event-emitter.ts`) then call `redactCredentials` on the shortened strings. `redactCredentials` (`src/runtime/kernel/redact.ts`) only replaces complete credential forms, so a credential cut by the truncation is not matched. The same order applies to prompt `STEP_END` excerpts (`runtime-event-emitter.ts`, around lines 245-246) and group `STEP_END` excerpts (`run-index-group.ts`, around lines 96-97).

Observed: `GET /runs/{id}/events` returned 29 of 30 characters of a dummy `--env` token in a prompt preview, where the control run showed `[REDACTED]`. `docs/architecture.md` (Secret redaction) promises credential values are replaced in `preview` and in `out_content` / `err_content` of every `STEP_END`; its listed exceptions do not cover a literal value that the runtime itself cuts.

### Required behavior

Add one helper in `redact.ts` and use it at all four cut sites (prompt preview, step excerpts, prompt `STEP_END` excerpts, group excerpts):

1. When the full text is in memory, redact it first, then shorten the redacted result.
2. When the text is a bounded read of a longer file, drop any trailing fragment that is a proper prefix of a credential form (raw, base64, base64url, hex, URL-encoded) before redacting. Apply this rule only when the bounded read actually filled its limit (bytes read equal the limit). On a read that was not cut, do not trim: otherwise ordinary trailing text that happens to match the start of a credential is lost (for example `Send the report to d` losing its final `d`).

`emitStep` writes its payload to the live `__JAIPH_EVENT__` stream (around `runtime-event-emitter.ts:117`) before it redacts. Once callers stop pre-cutting, `emitStep` must still cut the live copy of `out_content` / `err_content` to `MAX_EMBED` itself, and the live copy must also be redacted, so the live event does not grow with the full output or carry the secret.

### Acceptance criteria

- Tests, each failing on the current code:
  - A credential placed across offset 120 of a prompt: no prefix of the value longer than three characters appears in `run_summary.jsonl` or in the live event stream.
  - A credential placed across byte `MAX_EMBED` of a script's stdout: same assertion for `out_content`.
  - The same for a prompt `STEP_END` excerpt and a group excerpt.
- A test that an uncut read ending in text that matches a credential's first character keeps that text.
- Existing redaction tests pass.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `npm run arch:check` pass.

## Security: strip terminal control sequences from model and caller text on the operator's terminal #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox (bytes on the stream; no terminal emulator was run).

### Problem

Text from model output, and from serve/MCP caller arguments, reaches the operator's terminal with control sequences intact. The only sanitizer, `sanitizeMultilineLogForTerminal` (`src/cli/run/display.ts`, around lines 24-27), removes CR and SGR color codes (`ESC [ ... m`), and is applied only to log lines of the `jaiph run` progress tree (`src/cli/run/stderr-handler.ts`, around line 212). Other sinks apply no filtering:

- the typed-prompt parse error `Last line:` (`src/runtime/kernel/schema-extract.ts`, around line 101)
- raw runner stderr lines (`stderr-handler.ts`, around lines 259-264)
- the failed-step output block and the entry return value (`src/cli/run/report.ts`, around lines 71 and 101-104)
- step parameter previews (`src/cli/shared/format-params.ts`)
- the serve/MCP operator log mirror under `JAIPH_SERVER_LOG_RUNS` (`src/cli/shared/server-log.ts`, around lines 118-122, reached from `workflow-call.ts`)

Observed: OSC 52 (clipboard write), OSC 8 (hyperlink), OSC 0 (title), CSI 21t (title report), and cursor-up and line-erase sequences from a typed prompt's answer and from an MCP caller's argument reached the operator's stderr byte for byte. Depending on the terminal, this can rewrite or hide earlier lines (such as a FAIL line), show disguised links, or overwrite the clipboard.

### Required behavior

- Add one terminal-safe filter that removes: ESC-introduced sequences (CSI with any final byte; OSC, DCS, APC, PM, SOS terminated by BEL or ST), C1 controls U+0080-U+009F, and C0 controls other than newline and tab. A bare CR is normalized as today.
- Apply it at every operator-terminal sink that carries model or caller text: the progress-tree log subscriber, `stderr_line`, failed-step output, the typed-prompt `Last line`, the return value when stdout is a TTY, step-parameter previews, and `ServerLog.mirror`.
- jaiph's own colors still work: apply `colorize` after filtering.
- The return value written to a non-TTY stdout (a pipe or file) stays byte-exact, because scripts consume it.

### Acceptance criteria

- A unit test for the filter covering OSC 52 (BEL and ST terminated), OSC 8, CSI 3A, CSI 2K, CSI 21t, a C1 CSI (U+009B), and a bare CR: none survives, and newline, tab, and ordinary Unicode text survive.
- A test per sink listed above that feeds the payload and asserts no ESC (0x1B) or C1 byte reaches the captured operator stream. Each fails on the current code.
- A test that the return value written to a pipe is unchanged.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `npm run arch:check` pass.

## Security: prompt answer text must not be able to forge runtime events #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox.

### Problem

The runner sends events to the host as lines on stderr carrying the `__JAIPH_EVENT__` marker. Two gaps let model output forge them:

1. `parseLogEvent` and `parseStepEvent` (`src/cli/shared/events.ts`) find the marker with `indexOf` anywhere in a stderr line, not only at the start.
2. `extractJson` (`src/runtime/kernel/schema-extract.ts`, around line 101) writes unescaped model text (the `Last line:` of a typed-prompt parse failure) straight to the runner's stderr.

Observed: a crafted typed-prompt answer produced a forged failed step in the caller's result, a forged `step_end` hook payload with an arbitrary `out_file`, and a forged operator log line. The path is reachable from a serve caller (`POST /{def}`) whose input steers the prompt answer.

### Required behavior

- `extractJson` no longer writes model text to stderr. It returns the diagnostic, and the caller attaches it to the step's error (which travels JSON-encoded in `err_content`) or emits it through `emitter.emitLog`.
- On the host, an event is accepted only when the marker is at the very start of the stderr line. The existing unit test `parseLogEvent: handles prefix appearing after other text in line` (`src/cli/shared/events.test.ts`, around line 52) asserts the old mid-line acceptance and must be changed to assert rejection.
- Audit the runner for any other path that writes lower-trust text raw to the leader's stderr, and route it the same way. List what you found in the CHANGELOG entry.

Out of scope (a follow-up, not this task): moving events to a dedicated file descriptor so no raw stderr writer can ever forge one.

### Acceptance criteria

- A regression test: a typed prompt whose mocked answer is not valid JSON and contains a line starting with the event marker followed by a well-formed `STEP_END` (status failed) and a `LOG` event. Running it produces no extra step, no extra log line, no hook call, and no progress notification beyond the real failure. Fails on the current code.
- The parse-failure diagnostic (including the answer's last line) is still visible to the user in the step's error output.
- `events.test.ts` asserts that a marker after other text on the line is not parsed as an event.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Security: data equal to the absent-argument marker must not drop a nested def's argument #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox.

### Problem

An absent optional argument is signalled by a reserved in-band string (`ABSENT_ARG`, defined in `src/runtime/kernel/schema.ts`; `validateToolArgs` in `src/cli/shared/tool-args.ts` uses it to fill omitted optional slots on the wire). `executeDef` and `executeLocalDef` (`src/runtime/kernel/node-workflow-runtime.ts`, around line 909) compare every argument to that string on every call, although nested calls already carry absence out of band in the `absentArgs` set. Nothing at ingress rejects the reserved value (`validateToolArgs` in `src/cli/shared/tool-args.ts`, the string branch of `checkValue`, untyped prompt captures).

Observed: a record field whose value equals the marker made a nested def return its default instead of the value passed. For a required parameter made absent this way, the name is removed from scope and `interpolate` then resolves it from the environment: a nested required parameter named `LANG` returned the runner's `LANG` value.

Note on where entry arguments are bound: entry argument values are bound in `executeDef` plus `materializeTypedParams`, not in `bindEntryArgs`. String parameters travel as raw text on the host-to-runner hop, and the marker is how an omitted entry argument is signalled there.

### Required behavior

- Keep the marker comparison only on the entry path (the root `executeDef` call that binds host-supplied arguments). Drop it for nested calls (calls made with `inheritCallerMetadataScope` set) and for `executeLocalDef`, so nested calls rely on `absentArgs` only.
- Reject the reserved value at ingress when a caller supplies it as a value, so it can never arrive as data from outside: in `validateToolArgs` (REST and MCP answer 400 / tool error), before it fills omitted slots with the marker itself, and in the string branch of `checkValue`.
- `interpolate` returns an empty string, never an environment value, for a name that is a declared parameter of the current scope, even if it is unbound.

### Acceptance criteria

- Tests, each failing on the current code:
  - A nested def called with a string argument equal to the marker receives exactly that string (not its default).
  - A record field equal to the marker passed into a nested def is received unchanged.
  - An unbound declared parameter named like an environment variable (for example `LANG`) interpolates to an empty string.
  - `POST /{def}` and MCP `tools/call` with an argument equal to the marker are rejected before the run starts.
- Existing tests for omitted entry arguments, `T?` parameters, and parameter defaults (including absence passed through two def calls) still pass.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Security: release installers must refuse a signed binary of a different version than requested #dev-ready

Context: security audit of 0.17.0 (commit c3f97b6b), confirmed, low. Reproduced in a sandbox with a stand-in minisign verifier and a throwaway key.

### Problem

`docs/install` downloads the binary, `SHA256SUMS`, and `SHA256SUMS.minisig`, verifies the signature over `SHA256SUMS`, then matches the binary hash by asset file name. `SHA256SUMS` lists version-free asset names, so it is identical in shape across releases, and every release is signed with the same key. The requested ref is used only to build the download URL. A party that controls what the release URLs return (a mirror set through `JAIPH_RELEASE_BASE_URL`, a TLS-intercepting proxy, or the asset host) can answer a request for v0.17.0 with the complete signed asset set of v0.16.0. Observed: the installer printed `Release signature verified` and installed 0.16.0. The same happened through `actions/setup-jaiph/setup.sh` with a pinned version input. `docs/install.ps1` has the same shape.

### Required behavior

- In `docs/install`: when the requested ref is a version tag `vX.Y.Z`, run the staged, signature-checked binary with `--version` before it replaces the installed binary, and require the output to be exactly `jaiph X.Y.Z` (the rule `scripts/release-version-check.sh` applies at release time). Otherwise abort with a clear error and leave any installed binary untouched.
- The same check in `docs/install.ps1`, before `Copy-Item`.
- Regenerate `docs/install.sha256` after editing `docs/install` (format: `<sha256>  install`, as produced by `.jaiph/prepare_release.jh`).
- In `docs/setup.md` (where release signature verification is described), state the remaining limit: nightly builds share the signing key and print the package version, so this check does not stop a nightly build of the same version standing in for a stable one, and cannot bind the rolling nightly ref.

Out of scope (a follow-up, not this task): signing a statement that names the tag and commit (for example a tag line in `SHA256SUMS` or a minisign trusted comment) and checking it in both installers.

### Acceptance criteria

- A test (extend `e2e/tests/07_installer_binary.sh` or add one) with two local fixture asset sets signed by a throwaway key passed through `JAIPH_MINISIGN_PUBLIC_KEY`: requesting `v0.17.0` while served the set whose binary prints `jaiph 0.16.0` fails and does not install. Fails on the current code.
- The matching set still installs.
- `docs/install.sha256` matches `docs/install` (any existing checksum test passes).
- The PowerShell check is covered by `e2e/tests/installer_powershell.ps1` if that test can run it; otherwise say in the CHANGELOG entry that it is checked by source review only.
- CHANGELOG entry under `# Unreleased`, in the "All changes" section.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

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
