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

## Accept a trailing # comment after any statement, and compile the doc samples #dev-ready #in-progress

Source: code audit 2026-11-15. Reproduced with the built CLI.

### Current behavior

The docs contradict each other and the parser:

- `docs/grammar.md` line 23: "Trailing `#` on a step line is not a comment."
- `docs/grammar.md` line 346: trailing text after `log`/`fail`/`return` is an error "where a trailing `#` comment is still allowed".
- `rejectTrailingAfterString` (`src/parse/block-ctx.ts` around line 99) allows `#` after `fail "…"` and `return "…"`. `parseSayBody` (`src/parse/stmt-say.ts` around line 79) rejects it after `log "…"`.

Accepted today: `const a = "v"  # c`, `return "ok"  # c`, `fail "x"  # c`. Rejected: `log "x" # c`, `helper(h)  # c`, `const b = helper(h)  # c`, `if … {  # c`, `const y = 'date'()  # c`, `return h  # c`, `log h  # c`.

Doc samples fail for this reason: `docs/language.md` lines 171, 200, 365, 410–412, 417 and `docs/testing.md` lines 104–106. No test compiles doc samples; `integration/docs-grammar-language-split.test.ts` only greps.

### Required behavior

- A `#` preceded by whitespace, outside any string / `"""` block / script body, starts a comment that runs to end of line, after any complete statement and after a block-opening `{`, in `.jh` and `.test.jh`.
- The comment is kept as trivia and the formatter preserves it (normalised to two spaces before `#`).
- `docs/grammar.md` states one rule in both places.
- New integration test that extracts every `jaiph` / `jh` fenced block from `docs/*.md` and `README.md` and compiles it (wrap statement fragments in a def). A fence can opt out with an explicit marker (for example an HTML comment `<!-- no-compile: reason -->` on the line before); every opt-out carries a reason.

### Acceptance

- Each rejected form listed above now parses; add them to the valid txtar cases and to formatter round-trip tests.
- `#` inside a string, a `"""` block, an inline script and a script body is unchanged.
- The doc-sample test passes with all samples in `docs/language.md` and `docs/testing.md` compiled, not opted out, unless they show an error on purpose.
- `integration/format-roundtrip.test.ts`, `npm test`, `bash e2e/test_all.sh` pass. Tree-sitter / TextMate grammars under `grammars/` and `plugins/` highlight the trailing comment. CHANGELOG entry under Unreleased.

## Make parse errors for common agent mistakes say what to change #dev-ready #in-progress

Source: code audit 2026-11-15. Messages captured verbatim from the built CLI.

### Current behavior

| Input (inside a def) | Message today | Problem |
|---|---|---|
| `h` where `h` is a def (missing parentheses) | `E_PARSE not a statement; put the command in a script` (`src/parse/stmt-decl.ts` near line 198) | Sends the author to write a script instead of adding `()` |
| `while a == "x" {` | same message | No hint about `for` / `recover` |
| `log 'hello'` | `anonymous inline script requires argument list after closing quote: 'body'(args) or 'body'()` (`src/parse/inline-script.ts` near line 109) | A wrong-quote mistake reported as a script problem |
| `h() \|\| fail "x"` | `unexpected content after call call: '…'; shell redirection (>, \|, &) is not supported — use a script block` (`src/parse/core.ts` near line 91) | "call call" stutter, column 1, should point to `catch` |
| `const r = prompt Summarize this` | `after prompt body expected keyword "returns" with quoted schema … or end of line` | The real problem is the unquoted prompt body |
| `const r = prompt "x" returns { verdict: string }` | same message | `returns` is present; the schema lacks quotes |
| `if a == b {` / `if a {` | `invalid if syntax; expected: if <identifier> <op> <operand> { ... }` | Does not say which part is wrong |
| `export def main(a = "x")` | `invalid parameter name "a = "x""; must be an identifier` | Should say defaults and types are not supported |

### Required behavior

Messages (code stays `E_PARSE`, column points at the offending token, never column 1 unless that is where it is):

- bare identifier that is the name of a def or script visible to the parser in the same module → `"h" is a def; call it with parentheses: h()`. For any other bare word keep the existing message.
- `while …` → `"while" is not supported; use "for <name> in <list>" or "recover" to loop`. Same style for `try` (→ `catch`).
- single-quoted text after `log` / `logerr` / `logwarn` / `fail` / `return` with no `(` after the closing quote → `strings use double quotes: "hello"`.
- `call() || …` and `call() && …` → `"||" is not supported; handle failure with: call() catch (err) { … }`. Fix the "call call" stutter everywhere.
- unquoted prompt body → `prompt text must be a quoted string or """ block`.
- `returns` followed by a non-string → `returns schema must be a quoted string: returns "{ verdict: string }"`.
- `if` with a missing operator → `if needs a comparison: if <name> == "value" { … }`; `if` with a non-literal right operand → say the right side must be a string, regex or number literal (match what the parser really accepts).
- parameter with `=` or `:` → `parameters are bare names; default values and types are not supported`.

### Acceptance

- Every input in the table (plus `try {` and `h() && g()`) is in `test-fixtures/compiler-txtar/parse-errors.txt` with the new message and correct column; snapshot refreshed.
- No message in the snapshot contains `call call`.
- `docs/jaiph-skill.md` "common mistakes" section lists the same fixes; run `npm run build` so `src/runtime/embedded-assets.ts` matches it.
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.
