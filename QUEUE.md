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

## Typed records follow-up: reject indexing inside string interpolation #dev-ready

`${r.list[0]}` inside a string compiles and prints the literal text `${r.list[0]}` at runtime. That is a silent wrong output. The design (`design/2026-12-05-typed-records.md`, "The record value type", row Indexing and length) says indexing is `E_PARSE` with `indexing is not supported; iterate with for`.

### Current behavior

- `log "idx=${r.list[0]}"` where `r.list` is `[string]`: no diagnostic; the run logs `idx=${r.list[0]}`.
- `const v = r.list[0]`: `E_PARSE invalid const value; expected a string, number, call, prompt, match, or script` (generic message).
- `for x in r.list[0]` already gives the indexing message (task "for over arrays").

### Required behavior

1. In every orchestration string (`log`, `const` strings, call arguments, prompt bodies, `send` payloads, `return` strings, match arm strings), `${ident[…]}` and `${ident.field[…]}` are `E_PARSE` with `indexing is not supported; iterate with for`, reported at the `${` column.
2. A bare `r.list[0]` in a `const` value, `return`, call argument, or `if` / `match` subject gets the same message instead of the generic one.
3. Script bodies are untouched: `${arr[0]}` in a bash script body is bash syntax and must keep working.

### Acceptance

- Parser tests for each position in items 1 and 2 with line and column, and a test that a bash script body with `${arr[0]}` still compiles and runs.
- Add the cases to `test-fixtures/compiler-txtar/parse-errors.txt` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- `docs/grammar.md` validation catalog lists the case. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: put the type error in the catch / recover binding #dev-ready

When a typed script's output fails its `returns T` check, the step fails and `catch` / `recover` run, but the binding only holds the script's raw stdout. The message that explains the failure (`script "bad" returns R: list[0].path expected string, got number`) reaches the console and not the binding, so a repair body cannot see why it failed. The same applies to `prompt … returns T` validation failures and typed mock failures if they share the path.

### Current behavior

```jh
type R = { list: [{ path: string }] }
script bad = 'echo "{\"list\":[{\"path\":3}]}"' returns R
export def main() {
  bad() catch (e) {
    log "caught: ${e}"
  }
}
```

logs `caught: {"list":[{"path":3}]}`.

### Required behavior

1. For a typed-result failure (invalid JSON or shape mismatch) on a typed script or typed prompt, the failure binding's merged stream (stdout then stderr, per `docs/language.md` "catch and recover") also contains the error message, appended as the last line of the stderr part. The raw output stays in the binding before it, so a repair body can show both.
2. The step's `.err` capture and the run journal record the same message.
3. `recover` loops see the message on every failed attempt.

### Acceptance

- Runtime tests for a typed script and a typed prompt: `catch` binding contains the raw output and the message; `recover` repair body sees it on the first failed attempt and the retry succeeds.
- An e2e case extending the typed script results test (`e2e/tests/*script_returns*.sh`).
- `docs/language.md` (typed script results and the `catch` / `recover` section) states that the binding includes the validation message. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: fix three misleading diagnostics #dev-ready

Three typed-records error messages point the user the wrong way. Each fix is message-only; behaviour does not change.

### Required behavior

1. **`async` in a record literal field.** `const r = { a: async s() }` currently fails with `E_PARSE expected ':' after field "s" in record literal`. It must be `E_PARSE` `async is not allowed in a record literal field; bind it first: const h = async s()` at the `async` column.
2. **Bad typed entry argument.** `jaiph run file.jh 'nope'` for `export def main(r: R)` prints `argument "r": not valid JSON: …` and then `Run failed (exit 1) with no error output; inspect run_summary.jsonl …`. The second line contradicts the first. When the run failed on a typed entry argument, print only the argument message (and the exit code), not the "no error output" hint. Check the same path for `serve` and `jaiph mcp` responses.
3. **Unknown field wording.** `${r.nope}` says `field "nope" is not defined in the returns schema for "r"` even when `r` is a typed script capture, a record literal, a typed parameter, or a typed def result. Say `field "nope" is not defined on R for "r"` (type name, or `the record type` for an anonymous type), keeping the list of available fields.

### Acceptance

- Tests asserting each new message (parser test for 1, CLI test for 2 covering `jaiph run`, validator tests for 3 covering a script capture, a literal, a parameter, and a prompt capture).
- Update affected fixtures and snapshots in `test-fixtures/compiler-txtar/` (`UPDATE_SNAPSHOTS=1`).
- CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: MCP and serve schemas from typed entry parameters

Not dev-ready: needs a product decision on MCP output format. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

Typed entry-def parameters (`export def main(r: Review)`) are parsed at the entry, but `jaiph mcp` still advertises every parameter as a string in `tools/list` `inputSchema`, and `serve` does not describe them. Generate a JSON Schema per typed parameter from the type (records, enums, arrays, optional fields), accept a JSON object argument for it in MCP `tools/call` (not only a JSON string), and validate `serve` run requests the same way. Open question: whether a typed `: T` entry return becomes MCP structured output (`structuredContent` with `outputSchema`).

## Typed records follow-up: concurrent record literal fields with async

Not dev-ready: semantics need a decision. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

Record literal fields run one at a time. Allow `async` in a field (`{ a: async f(), b: async g() }`) so fan-out runs concurrently and the literal is built when every field is joined. Decide failure semantics (cancel siblings or let them finish), whether `catch` on the literal step becomes allowed at the same time, and how each field appears in the run tree.

## Typed records follow-up: optional record fields as typed bindings

Not dev-ready: needs a narrowing rule. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

Optional record or array fields (`opt?: { x: string }`) can only be read as text today; `r.opt.x`, `const o = r.opt`, and passing `r.opt` to a typed parameter are `E_VALIDATE`. Design a narrowing rule (for example `if r.opt != "" { … }` narrows `r.opt` to its record type inside the block) and implement it in the validator.

## Typed records follow-up: array indexing and length

Not dev-ready: decide whether this is wanted at all. Design: `design/2026-12-05-typed-records.md`, "Follow-ups".

`r.list[0]` and a length read are not supported; `for` is the only way to reach elements. Decide whether to add `r.list[0]` (with an out-of-range failure) and a length form, or keep `for` as the only access path.
