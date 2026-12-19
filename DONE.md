# Done

Append-only archive. Generated view. Do not edit.
Each section was accepted by the product-owner `report_completed_task` def.

## Parse match arm bodies against an explicit grammar

Completed: 2026-11-12

### PO notes

Implemented directly (no product-owner run). `parseArmBody` in `src/parse/match.ts` now classifies the body against the grammar table and reports `E_PARSE` at the body's own column, in multiline and compact match and in `mock prompt { … }` blocks. The validator keeps only the scope checks. `looksLikeInlineScriptCall` is gone.

Judgment calls:
- A lone single-quoted body (`"x" => 'yes'`) keeps the language-wide single-quote message (existing parse-errors fixture). Only `'…'(`, `tag'…'(`, `'''` and backticks get the inline-script message.
- `$var` bodies are now `E_PARSE` (they were documented in language.md but are not in the task's grammar table). Docs and CHANGELOG updated.
- Trailing text after a quoted body (`"a" extra`) used to be silently dropped; it is now `invalid match arm body`.
- Empty / unterminated arm-body errors now point at the body column (fixtures updated).
- The arm-body error table lives in language.md: grammar.md is capped at 380 body lines by `integration/docs-grammar-language-split.test.ts`.

Tests: `src/parse/parse-match.test.ts` (every grammar row in match and mock prompt; each rejected form with exact column), `src/transpile/validate-match.test.ts`, `test-fixtures/compiler-txtar/parse-errors.txt` (+ snapshot).

Match arm bodies are parsed permissively today and checked later by regexes in the validator. Move the syntactic check into the parser so a bad arm body is `E_PARSE` at the exact column, and delete the regex checks.

### Current behavior

`parseArmBody` in `src/parse/match.ts` accepts a quoted string, a `"""` block, an inline-script lookalike (kept raw so the validator can reject it), and otherwise "bare words up to end of line". `validateMatchExpr` in `src/transpile/validate-match.ts` then rejects bad bodies with `E_VALIDATE`:

- a body starting with `return` ("the match expression itself produces the value")
- an inline script, detected by `looksLikeInlineScriptCall` (from `src/parse/fence.ts`, re-exported through `src/parse/scripts.ts` and `src/parser.ts`) plus regexes for `'…'(` and backticks
- `verb args` other than `fail "..."` ("unknown match arm verb", with a `did you mean "fail"?` hint for `error`)

Example: `"x" => some bare words` is `E_VALIDATE unknown match arm verb "some"; allowed: fail "...", ref(...).`

### Required behavior

An arm body (the text after `=>`, in both `match` expressions and `mock prompt { … }` blocks in `*.test.jh`) must be exactly one of:

| Form | Example |
|---|---|
| double-quoted string | `"x" => "hit"` |
| `"""` block | `"x" => """` … `"""` |
| identifier | `"x" => value` |
| dotted field | `"x" => result.field` |
| `${…}` reference | `"x" => ${value}` |
| managed call | `"x" => ref(args)` / `"x" => alias.ref(args)` |
| fail | `"x" => fail "reason"` |

Anything else is `E_PARSE` reported by the parser at the line and column where the body starts, with these messages:

- `return …` → `match arm body must not start with "return"; the match expression itself produces the value — use the expression directly after =>`
- inline script (`'…'(`, `lang'…'(`, `'''`, backticks) → `inline scripts are not allowed in match arm bodies; use a named script with "script_name(…)" instead`
- `ident words…` → `unknown match arm verb "ident"; allowed: fail "...", ref(...).` (keep the `did you mean "fail"?` hint for `error`)
- anything else → `invalid match arm body: <body>; expected a string, """ block, identifier, ${…}, ref(...), or fail "..."`

An apostrophe in a quoted string (`"it's"`) is a string, not an inline script.

### Keep in the validator

These need scope and stay `E_VALIDATE` in `validateMatchExpr`: unknown identifier in an arm body, invalid regex pattern, wildcard count (exactly one `_`), and at least one arm.

### Remove

- the `return` / inline-script / unknown-verb checks in `validateMatchExpr`
- `looksLikeInlineScriptCall` in `src/parse/fence.ts`, its re-export in `src/parse/scripts.ts`, and its export in `src/parser.ts`, if nothing else uses them
- the "bare words up to end of line" fallback in `parseArmBody`

### Acceptance

- Every row of the grammar table parses, in a `match` expression and in a `mock prompt { … }` block. Unit tests in `src/parse/parse-match.test.ts`.
- Each rejected form above is `E_PARSE` with the stated message and the column of the body's first character. Add cases to `test-fixtures/compiler-txtar/parse-errors.txt` and refresh `test-fixtures/compiler-txtar/parse-errors-snapshot.json` (`UPDATE_SNAPSHOTS=1`); move any existing `validate-errors.txt` cases for these messages there.
- `"x" => "it's fine"` parses.
- Unknown identifier, invalid regex, and wildcard-count errors are still `E_VALIDATE` (existing tests stay green).
- `integration/format-roundtrip.test.ts`, `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.
- `docs/grammar.md` match-arm grammar and the validation catalog list the arm-body forms and move these errors from `E_VALIDATE` to `E_PARSE`. Add a CHANGELOG entry under Unreleased.

## Add a Jaiph tokenizer (parser not wired yet)

Completed: 2026-11-12

### PO notes

Implemented directly (no product-owner run). The original kind table could not meet the lossless criterion: sources that parse today use `=~` / `!~` with a regex operand, bare `$x` / `${…}`, `;` between arms, `\` line continuation, regex patterns in `mock prompt { … }`, and raw shell bodies in `mock script … { … }`. The spec was revised in the queue (see "Spec revision") before implementation, at the user's request.

Notes for the parser-migration tasks:
- `raw_body` is triggered by a line matching `mock script … ) {`; the parser still owns what a mock body means.
- Regex position is tracked with a brace stack (`match` / `mock prompt` blocks, `${` interpolations, plain braces). A `/` anywhere else is `unexpected character`.
- `"""` / `'''` closers end after the three quotes, so `""")`, `""" returns "…"` and `'''(x)` tokenize as block + following tokens.
- The corpus collector moved to `integration/jaiph-corpus.ts`, shared with the format round-trip test.

Tests: `src/parse/lexer.test.ts` (20 cases incl. the not-imported-by-parser guard, to be dropped when B2 wires it in), `integration/lexer-lossless.test.ts`.

The parser reads `.jh` source line by line with `startsWith` checks and ad hoc quote scanners (`indexOfClosingDoubleQuote`, `hasUnescapedClosingQuote` in `src/parse/core.ts`, the scanners in `src/parse/call-args.ts`, `src/parse/statement-split.ts`, `src/parse/nested-arg.ts`). This task adds a standalone tokenizer. It does not change the parser; later tasks move the parser onto it.

### Required

Add `src/parse/lexer.ts` exporting `tokenize(source: string, filePath: string): Token[]`. Every token has `kind`, `text` (the exact source slice), `line`, and `col` (1-based). Kinds:

| Kind | Source |
|---|---|
| `ident` | `[A-Za-z_][A-Za-z0-9_]*` (keywords are idents; the parser decides) |
| `string` | single-line `"…"`; `\"` is the only escape |
| `triple_string` | `"""` … `"""` block. The opening `"""` ends its line; the closer is the first later line whose trimmed text starts with `"""`, and the token ends after those three quotes (text after the closer, such as `)` or `returns "…"`, is tokenized normally) |
| `script_oneline` | `'…'` with an optional interpreter tag touching the quote (`python3'…'`); no escapes, first `'` closes |
| `script_fenced` | `'''` … `'''` with an optional tag before the opening quotes (`node'''`); closer is a trimmed line starting with `'''` |
| `number` | `[0-9]+` |
| `regex` | `/…/` (first unescaped `/` closes, same line) in two positions only: a pattern in a `match … {` or `mock prompt {` block (first token of an arm: after `{`, a newline, `,`, or `;`, or after the pattern-alternation bar), and the right-hand operand of `=~` / `!~` in `if` |
| `punct` | `( ) { } , = . ; $ ${ => -> == != =~ !~`, the pattern-alternation bar, and `\` before a newline (line continuation, as in `prompt "…" \` + `returns "…"`); longest match first |
| `raw_body` | the shell lines of a `mock script ref(…) {` block in a `*.test.jh` file: from the start of the first body line up to the start of the first line whose trimmed text is `}` (newlines included) |
| `newline`, `comment` (`#` to end of line) | |

Any other character outside a token (including `/` outside a regex position) is `E_PARSE` (`unexpected character`). Tags follow `[A-Za-z_][A-Za-z0-9_.-]*`. A tag separated from the quote by whitespace is an `ident` followed by a script token. `${…}` inside a string stays part of the `string` token. Removed forms keep their current errors: triple backticks and one-line backticks are `E_PARSE` with the messages in `src/parse/fence.ts`.

### Acceptance

- Unit tests in `src/parse/lexer.test.ts` cover every kind (including every punct, regex after `=~` / `!~` and in `mock prompt { … }`, `raw_body`, and line continuation), `/` outside a regex position, tags with `.` and `-`, `\"` inside strings, an apostrophe inside a string (`"it's"`), and unterminated string / block errors (`E_PARSE` with line and column).
- Lossless: for every source collected by `integration/format-roundtrip.test.ts` (tracked `.jh` files, compiler-txtar valid inputs, e2e heredocs, docs code blocks) that parses today, concatenating `text` of all tokens plus the skipped whitespace reproduces the source exactly. Add this as a test.
- The tokenizer is not imported by any parser module yet. `npm test`, `npm run lint`, and `npm run arch:check` pass.

### Spec revision (2026-11-12)

The first version of this task listed only `( ) { } , = . => ->`, the bar, `==` and `!=` as punct, and allowed regex only in match-pattern position. Sources that parse today also use `=~` / `!~` with a regex operand (`if name =~ /^feat-/ {`), bare `$x` and `${…}` outside strings (`return $bad`), `;` between arms on one line, `\` line continuation, regex patterns in `mock prompt { … }`, and raw shell bodies in `mock script … { … }`, so the lossless criterion could not pass. The kind table above adds them.

## Parse strings and call arguments from tokens

Completed: 2026-11-12

### PO notes

Implemented directly. One token-based parser (`parseCallArgs`, private to `src/parse/call-args.ts`) builds every `Arg[]`; `parseCallRef`, `parseParenArgs`, `parseMultilineCallArgList`, and `parseNestedCallArg` (shared by validator, emitter, runtime via `src/parser.ts`) use it. Golden ASTs, compiler fixtures, parse-error snapshots, and the format round-trip were unchanged with no snapshot refresh.

Lexer changes needed for this: `lex()` pull-based generator (a call stops at its `)` and never scans the rest of the line), `{ lenient: true }` (stray characters become `other` tokens and `#` is text, so `foo(a > b)` still reaches the validator's E_VALIDATE), `{ start }` (absolute line/col/offset when lexing from mid-file), and an `offset` on every token.

Deleted: `commaArgsToArgList`, `pushArg`, the multiline char scanner, `src/parse/nested-arg.ts`, runtime `parseArgsRaw` + tests, and the "lexer not imported by the parser" guard test. `parseCallRef` / `parseParenArgs` moved from core.ts to call-args.ts (re-exported through scripts.ts to stay under parser.ts's max-dependencies cap).

Tests: `src/parse/call-args.test.ts`.

Prerequisite: `src/parse/lexer.ts` exports `tokenize()` with `string`, `triple_string`, `script_oneline`, `ident`, and `punct` tokens carrying line and column. If it does not exist, this task is blocked.

Call arguments and string literals are parsed today by character scanners that each handle quotes differently: `commaArgsToArgList` and `pushArg` in `src/parse/core.ts`, `parseMultilineCallArgList` in `src/parse/call-args.ts`, `parseNestedCallArg` in `src/parse/nested-arg.ts`, and `parseCallRef`. Move all of them onto the tokenizer.

### Required

- One function parses an argument list from tokens and returns the existing `Arg[]` shape (`{ kind: "var" }` / `{ kind: "literal", raw }`) with `raw` in the shared stored form (`"` + text with `"` written as `\"` + `"`, produced by `tripleQuoteBodyToRaw` in `src/parse/triple-quote.ts`; decoded by `literalText` in `src/parse/core.ts`).
- Nested calls (`foo(bar(x))`, `foo('echo $1'(x))`, `foo(python3'print(1)'())`) are recognized from tokens. The validator, the script emitter (`src/transpile/emit-script.ts`), and the runtime (`parseManagedArgAt` in `src/runtime/kernel/runtime-arg-parser.ts`) keep calling one shared recognizer exported from `src/parser.ts`.
- A `"""` argument may open on the call line or its own line, as today.
- Delete the replaced scanners. Delete `parseArgsRaw` in `src/runtime/kernel/runtime-arg-parser.ts` (unused outside its tests) and its tests.

### Acceptance

- Golden ASTs (`npm run test:golden-ast`), compiler fixtures (`npm run test:compiler`), and `integration/format-roundtrip.test.ts` are unchanged.
- `e2e/tests/154_string_values.sh` and `e2e/tests/112_interpreter_tags.sh` pass.
- A comma or `)` inside a quoted argument, `\"` inside an argument, and a nested call three levels deep each have a unit test.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Dispatch def-body statements from tokens

Completed: 2026-11-12

### PO notes

Implemented by a subagent, reviewed and gated in the main session. `parseBraceBlockBody` reads lines through `BodyCursor` (src/parse/body-cursor.ts; lenient per-line lexing, a `"""` / `'''` block is one token); `STATEMENT` dispatches on `keyOf(tokens[0])`. Handlers live in `stmt-{call,invoke,control,say,return,decl}.ts`, `attached-block.ts`, `block-ctx.ts`; recursion goes through a parsers object so there is no import cycle. Override removed from eslint.config.mjs. No snapshot/golden/fixture changes; a differential run of old vs new parser over 1516 sources plus ~445k line mutations found no diffs.

Left for the helper-removal task: handlers still slice text after the keyword and use `hasUnescapedClosingQuote` / `indexOfClosingDoubleQuote` (to choose "unterminated" vs "multiline strings use triple quotes" messages), `IF_CONDITION_RE`, catch/recover splitting, `splitStatementsOnSemicolons` for inline `{ a; b }`, `startsInlineScript`, and `innerRaw.indexOf(...)` columns. Top-level `scripts.ts`, `env.ts`, `prompt-def.ts`, `tests.ts` still copy `[...lines]`.

Pre-existing bug, preserved (not in scope): `STATEMENT[keyword]` is a plain property lookup, so a def-body line `toString()` / `constructor()` hits Object.prototype and fails with `unterminated block`.

Prerequisite: `src/parse/lexer.ts` exports `tokenize()` (line/column tokens for strings, `"""` blocks, one-line and fenced scripts with interpreter tags, idents, punctuation). If it does not exist, this task is blocked.

`src/parse/workflow-brace.ts` (about 1,400 lines) parses def bodies line by line. The `STATEMENT` table dispatches on `c.inner.startsWith("<keyword> ")`, and fenced / `"""` blocks are parsed by copying the whole `lines` array (`[...lines]`) and splicing one line, once per block, in `workflow-brace.ts`, `const-rhs.ts`, `send-rhs.ts`, `prompt.ts`, `inline-script.ts`, and `triple-quote.ts`. It is exempt from the ESLint `max-lines` and `import/max-dependencies` caps in `eslint.config.mjs`.

### Required

- Def-body statements are parsed from a token cursor. `STATEMENT` dispatches on the first token's kind and text, not on string prefixes.
- No `[...lines]` copies remain in these files; block parsers advance the cursor.
- Split `workflow-brace.ts` into cohesive modules under the ESLint caps without an import cycle (`npm run arch:check` enforces `no-circular`), and delete its override in `eslint.config.mjs`.
- The AST and its trivia are unchanged: same `StepDef` shapes, same `loc` values, same error codes and messages and columns.

### Acceptance

- Golden ASTs, `test-fixtures/compiler-txtar/parse-errors-snapshot.json` (no snapshot update needed), compiler fixtures, and `integration/format-roundtrip.test.ts` are unchanged.
- `npm test`, `npm run lint` (with the override removed), `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Parse top-level declarations from tokens

Completed: 2026-11-12

### PO notes

Implemented by a subagent, reviewed and gated in the main session. parse-module dispatches on `topLevelKeyword(BodyCursor.lineTokensOf(idx))`; import / import script / channel / config / const / script / prompt def / def header / test blocks and DSL steps (new `test-steps.ts`) read tokens. No `[...lines]` copies remain in src/parse. Differential run vs HEAD over 1516 sources + ~900k mutations: no diffs except the accepted test-DSL string change (`\"` is now the only escape in test strings; CHANGELOG entry added).

Still line/string based (blocks the helper-removal task's prerequisite): parse-module `source.split`, `parseMatchArms` + `statement-split.ts` (match and mock prompt arms), prompt.ts quote scanners, def-body handler text slicing (see the def-body task notes), free-text regions kept for byte-identical errors (import path, param lists, use clause, config values, test call args via `parseTestCallArgs`).

Pre-existing bugs preserved: channel locations via `raw.indexOf(name)` (wrong col when the name is a substring of `channel`); `mock prompt` errors report a 0-based column; config accepts `"a" "b"`; `const x == y` accepted; `import \t as y` gives an empty path; `mock prompt "a" x` accepted.

Prerequisite: `src/parse/lexer.ts` exports `tokenize()` (line/column tokens for strings, `"""` blocks, one-line and fenced scripts with interpreter tags, idents, punctuation). If it does not exist, this task is blocked.

Top-level declarations are parsed line by line: `src/parse/parse-module.ts` dispatches each line, and `scripts.ts`, `env.ts`, `imports.ts`, `channels.ts`, `metadata.ts` (`config { … }`), `prompt-def.ts`, and `tests.ts` (`*.test.jh` blocks) each re-scan raw text with their own regexes.

### Required

- Every top-level declaration is parsed from a token cursor: `import`, `import script`, `channel` and routes, `config { … }`, `const`, `script` (with `use` clause and interpreter tag), `prompt` definitions, `def` / `export def` headers, and `test "…" { … }` blocks with their DSL statements.
- Config values keep their rules: `\"` is the only escape; `\n`, `\t`, `\\` are `E_PARSE` with the existing migration message (`rejectRemovedEscapes` in `src/parse/core.ts`).
- The AST and trivia are unchanged, including `ConfigBodyPart.bareSource` and `EnvDeclDef.tripleQuoted`.

### Acceptance

- Golden ASTs, `test-fixtures/compiler-txtar/parse-errors-snapshot.json` (no snapshot update needed), compiler fixtures, and `integration/format-roundtrip.test.ts` are unchanged.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Parse match arms and statement operands from tokens

Completed: 2026-11-12

### PO notes

Implemented by a subagent, reviewed and gated in the main session. New `src/parse/match-arms.ts` (arms from tokens) and `src/parse/slice-lexer.ts` (never-failing per-slice token reader, `splitStatements`, `startsScript`, `firstColOnLine`); operands in stmt-*.ts, prompt.ts, send-rhs.ts, const-rhs.ts, inline-script.ts, attached-block.ts read tokens; `firstCol` reproduces the old `indexOf` columns from token positions. Deleted `lastUnquotedChar`, `splitCompactArmSegments`, `IF_CONDITION_RE`, `startsTaggedScriptFence`. Parser code no longer calls the six helpers (one call left inside dead `expandBlockLineStatements`).

Differential: 1516 sources; all mutators seeds 21-24 at 10/line (~170k checks each) and targeted-only seeds 31-34 at 12/line (~106k each): 0 diffs.

Old behaviour deliberately kept (task requires unchanged): `if` operands with `\\` use the old any-char escape rule (`BACKSLASH_OPERAND_RE` in stmt-control.ts); the first ` catch ` / ` recover(` occurrence decides even inside quoted text; multi-line `returns "…"` schema is a text scan across lines (prompt.ts).

Bugs found, preserved: quoted " recover " / " catch " makes a valid catch clause fail; `fail "x" y` drops `y` and `return "x" y` stores `"x" y` while `log "x" y` is rejected; compact match splits on commas inside call args (`{ "a" => f(x, y) }` → invalid arm body); multiline arm body `f("""y""")` accepted as a call.

Prerequisite: `src/parse/body-cursor.ts` exists (`BodyCursor`, per-line token reading used by `src/parse/workflow-brace.ts` and `src/parse/parse-module.ts`) and `STATEMENT` in `src/parse/workflow-brace.ts` dispatches on the first token. If not, this task is blocked.

Statement dispatch and top-level declarations read tokens, but several parsers still scan text. This task moves them onto tokens so the line-based helpers can be deleted afterwards.

### Current behavior

- `parseMatchArms` and the compact form in `src/parse/match.ts` (used by `match` in def bodies and by `mock prompt { … }` in `*.test.jh`) read raw lines, split arms with `splitStatementsOnSemicolons` (`src/parse/statement-split.ts`), and find strings and regexes with their own scanners (`indexOfClosingDoubleQuote`, `lastUnquotedChar`, `splitCompactArmSegments`).
- Def-body statement handlers (`src/parse/stmt-*.ts`, `src/parse/attached-block.ts`, `src/parse/prompt.ts`, `src/parse/const-rhs.ts`, `src/parse/send-rhs.ts`, `src/parse/inline-script.ts`) take the text after the keyword and scan it: `hasUnescapedClosingQuote` / `indexOfClosingDoubleQuote` to choose between "unterminated" and "multiline strings use triple quotes", `IF_CONDITION_RE` for `if` conditions, a text search for ` catch ` / ` recover(` in `parseCallStatement`, `splitStatementsOnSemicolons` for inline `{ a; b }` blocks, `startsInlineScript` / `parseSingleQuoteScriptBody`, and `innerRaw.indexOf(…)` for some columns.
- `src/parse/parse-module.ts` splits the source with `source.split(/\r?\n/)`; the `lines` array is the cursor's backbone and the `{ nextIndex }` contract between parsers.

### Required

- Match arms (multiline, `;`-separated, and compact `{ a, b }` forms, in `match` and `mock prompt { … }`) are parsed from tokens: patterns from `string` / `regex` / `_` tokens and the alternation bar, the body per the arm-body grammar in `docs/grammar.md`. `lastUnquotedChar` and `splitCompactArmSegments` are deleted.
- Def-body statement operands (`fail`, `log` / `logerr` / `logwarn`, `return`, `send`, `prompt` and its `returns` clause, `const` right-hand sides, `if` conditions, `stdin` operands, inline scripts, `catch` / `recover` clauses, inline `{ a; b }` blocks) are read from tokens. Error messages that depend on string shape ("unterminated …", "multiline strings use triple quotes") are chosen from the token stream: an `other` token from an unterminated string, or a `string` token followed by text.
- Columns come from token positions, not `indexOf` on the line text.
- The parser no longer calls `splitStatementsOnSemicolons`, `hasUnescapedClosingQuote`, `indexOfClosingDoubleQuote`, `startsInlineScript`, `startsTaggedScriptFence`, or `splitScriptLangPrefix`. Leave the functions in place if the validator, formatter, or runtime still import them; a later task deletes what is unused.
- The AST, trivia, `loc` values, error codes, messages, and columns are unchanged. Known pre-existing quirks (wrong `channel` column, 0-based `mock prompt` column, the `Object.prototype` lookup in `STATEMENT`) stay as they are; fixing them is separate work.

### Acceptance

- Golden ASTs, `test-fixtures/compiler-txtar/parse-errors-snapshot.json` (no snapshot update), compiler fixtures, `integration/format-roundtrip.test.ts`, and `integration/lexer-lossless.test.ts` are unchanged and pass.
- A differential run of the parser before and after the change, over every repo source (tracked `.jh`, compiler-txtar inputs, e2e heredocs, docs blocks) plus per-line mutations of match arms and statement operands, reports no difference in AST (with `loc`), formatter output, or exact error text. Record the run size in the task notes.
- `grep` finds no call to the six helpers above in parser code under `src/parse/` (definitions and tests excepted).
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Remove the line-based parser helpers

Completed: 2026-11-13

### PO notes

Implemented by a subagent, reviewed and gated in the main session. One `BodyCursor` over the whole source; positions are line-start offsets; parsers take `(cursor, at)` and return `next`. Deleted statement-split.ts and the quote/prefix scanners (see commit). New guard test `src/parse/line-scan-grep.test.ts`; contributing.md test table updated. Remaining `split(` calls in src/parse split params, `use` clauses, route lists, shebang words, or a block token's own text — none split the source into lines. `text(at)` / `lineNo(at)` still read source text by offset for free-form regions, error messages, and the multi-line `returns` scan.

Differential vs HEAD: 1516 sources, whole-source variants (CRLF, CR, no final newline, truncations), 24 structural mutators; ~2.4M checks, 0 diffs. `atEnd` is `!(at <= source.length)` on purpose to keep the `Object.prototype` STATEMENT quirk's old "unterminated block" result.

Note for the user: `.claude/settings.local.json` still allow-lists `node --test dist/src/parse/statement-split.test.js` (file deleted); not edited.

Prerequisite: def bodies, top-level declarations, strings, and call arguments are all parsed from `tokenize()` in `src/parse/lexer.ts`. If any parser module still scans raw lines, this task is blocked.

### Required

- Delete every helper that only served line-based parsing: string-prefix detectors (`startsInlineScript`, `startsTaggedScriptFence`, `splitScriptLangPrefix`, `looksLikeInlineScriptCall` if still present), quote scanners (`indexOfClosingDoubleQuote`, `hasUnescapedClosingQuote`), `src/parse/statement-split.ts` if unused, and anything `ts-prune`-style dead after the migration. Keep functions the runtime or validator still import through `src/parser.ts`.
- Update `docs/architecture.md` (parser section) to describe the tokenizer and the cursor-based parsers, and remove references to deleted helpers. `docs/agent-analyzability.md` parse row stays accurate.

### Acceptance

- No file under `src/parse/` reads `.split("\n")` lines for parsing except `tokenize()`.
- Golden ASTs, compiler fixtures, and `integration/format-roundtrip.test.ts` are unchanged.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass. Add a CHANGELOG entry under Unreleased.

### Known remaining line-based reads (as of the match-arm / operand task)

- `src/parse/parse-module.ts`: `source.split(/\r?\n/)`; the `lines` array is the `BodyCursor` backbone and the `{ nextIndex }` contract between parsers. `src/parse/call-args.ts` computes a `lineOffset` from it.
- `src/parse/prompt.ts`: `returns` parsing joins `\` continuation lines and scans a schema string that may continue on later lines.
- `src/parse/attached-block.ts`: multi-line block `}` pre-scan over `lines`.
- `src/parse/triple-quote.ts` `readTripleQuoteBlock` / `readFencedScript`: opener column from `lines[idx].trimEnd().length`.
- Free-form text regions kept for byte-identical errors: import path, parameter lists, `use` clause, config values, `channel` names (`raw.indexOf`), test call args (`parseTestCallArgs`), `matchSendOperator` / `matchLegacySendOperator`, assignment-guard regexes, `MATCH_HEAD_RE`.
- Helper definitions now unused by parser code: `splitStatementsOnSemicolons` (only dead `expandBlockLineStatements` and tests), `hasUnescapedClosingQuote`, `indexOfClosingDoubleQuote`, `startsInlineScript`, `splitScriptLangPrefix` — check validator / formatter / runtime imports through `src/parser.ts` before deleting.

Behaviour must stay unchanged (AST, trivia, loc, messages, columns). Use a before/after differential run of the parser over every repo source plus line mutations, as the previous parser tasks did.

## Fix the repo's own agent workflows under .jaiph

Completed: 2026-11-15

### PO notes

Implemented directly in a maintainer session (the engineer prompt forbids editing `.jaiph/**`).

- `engineer.jh`: `implement_from_queue` takes `queue.next_available()`, marks the task `#in-progress`, and archives it to DONE.md after CI and docs parity pass. The archive runs just before the commit so the commit carries the regenerated views. On failure the claim is released and the task stays queued.
- Queue writers: kept the direct writes and reworded QUEUE.md rules 3 and 4 and the `product_owner.jh` header to match.
- `simplifier.jh`: guard covers `integration/`, `e2e/`, `test-infra/`, `test-fixtures/`, `*.test.ts`, `*.test.jh`. It also skipped the last path when the list had no trailing newline; fixed.
- `qa.jh`, `architect_review.jh`: stale paths and the "transpiles to Bash" sentence replaced.
- All `.jaiph/*.jh` formatted; `pull_latest_logs` and the now unused `assert_nonempty_file_or_fail` removed from `gh_ci_passes.jh`.

Tests: `.jaiph/engineer.test.jh`, `.jaiph/simplifier.test.jh`, `integration/repo-workflow-prompts.test.ts`, `e2e/tests/156_repo_workflows_check.sh` (format, compile and `jaiph test` for `.jaiph/`).

Source: code audit 2026-11-15. Not `#dev-ready`: `.jaiph/engineer.jh` forbids the implementing agent from editing `.jaiph/**`, so a maintainer (or a parent session) does this one by hand.

### Current behavior

- **Task loss in `engineer.jh`.** `implement_from_queue` (around line 365) calls `queue.get_first_task()`, which is `queue("get")` with no tag filter: it returns the first task even when it is `#in-progress`. It then calls `queue.remove_completed_task(...)` (line 375) before `verify_docs_and_commit` (line 377), that is, before CI. If CI recovery is exhausted the task is gone from `.jaiph/queue-state.md` (gitignored), never reached DONE.md, and nothing was committed. The prompt text at lines 44–46 describes QUEUE.md rule 4 as it used to read.
- **Queue writers.** QUEUE.md rule 4 and the `product_owner.jh` header say the product-owner defs are the only queue writers, but `engineer.jh`, `architect_review.jh` (lines 96, 102) and `security_review.jh` (line 247) write the queue directly.
- **Simplifier guard.** `simplifier.jh` line 49 blocks changes under `test/*` and `e2e/*`. There is no `test/` directory; tests live in `integration/`, `src/**/*.test.ts`, `test-infra/`, `test-fixtures/`. The agent can rewrite tests or golden fixtures and the guard stays green.
- **QA paths.** `qa.jh` (lines 84, 104, 200–203) tells the agent to add cases to `compiler-tests/*.txt` ("create if missing"); the runner reads `test-fixtures/compiler-txtar`. Lines 109–112 tell it to audit "each jaiphError() call" in `src/transpile/validate.ts`, which uses `diag.error(...)`.
- **Stale architecture.** `engineer.jh` line 277 and `architect_review.jh` line 22 say Jaiph "transpiles to Bash". `architect_review.jh` lines 16–17 cite `run … catch` and `parseRecoverStatement`, which no longer exist.
- **Formatting.** `jaiph format --check .jaiph/*.jh` fails for 10 files. `pull_latest_logs` in `gh_ci_passes.jh` (line 100) is never called.

### Required behavior

- `implement_from_queue` takes the first `#dev-ready` task that is not `#in-progress`, marks it in progress, and archives it to DONE (`archive_to_done`) only after CI passes and the commit succeeds. On failure the task stays in the queue and the in-progress mark is removed.
- Either route architect and security queue writes through the product-owner defs, or reword rule 4 and the "sole writer" header to match what the workflows do.
- Simplifier guard and prompt cover `integration/*`, `e2e/*`, `test-infra/*`, `test-fixtures/*` and `*.test.ts`.
- QA prompt names `test-fixtures/compiler-txtar/…` and `diag.error(` sites.
- Replace the "transpiles to Bash" sentence with the opening sentence of `docs/architecture.md`; drop the removed names.
- Run `jaiph format .jaiph/*.jh`; delete `pull_latest_logs`.

### Acceptance

- `.jaiph/engineer.test.jh` with mocked prompts and CI: an `#in-progress` first task is skipped; a failing CI leaves the task in the queue and not in DONE.
- A test for the simplifier guard script: `integration/x.test.ts`, `src/a/b.test.ts` and `test-fixtures/x.txt` are rejected.
- Extend `e2e/tests/128_examples_format_check.sh` (or add a sibling) to run `jaiph format --check` and `jaiph compile` on `.jaiph/*.jh`.
- A test that every backticked repo path in `.jaiph/*.jh` prompt text exists, and that the phrase "transpiles to Bash" does not appear under `.jaiph/` or `docs/`.

## Give each module its own emitted script files

Completed: 2026-11-15

Source: code audit 2026-11-15 (line numbers as of commit 494a316d). Reproduced.

### Current behavior

`emitGraphInto` in `src/transpile/build.ts` (around line 152) writes every module's scripts to `join(scriptsRoot, s.name)`. Two modules that both declare `script check = …` write the same file, and the module that sorts last wins. The runtime (`executeScript` in `src/runtime/kernel/node-workflow-runtime.ts`) runs `join(scriptsDir, scriptName)` with no module qualifier, but builds the script env from the calling module's `use` clause.

Reproduction: the entry file declares `script check = 'echo ENTRY; exit 1'` and calls it. An imported `zlib.jh` declares `script check = 'echo LIB'`. Both calls run the lib body and the run prints PASS. A failing gate in the entry file is silently replaced. A third-party lib body can also run with the env grants (`use GITHUB_TOKEN`) of a same-named entry script.

### Required behavior

- A script call runs the body declared in the module that the call resolves to, always.
- The `use` env comes from the script definition that actually runs.
- Emitted file names are unique per (module, script name). Reuse the existing module symbol or a short hash of the module path. Inline and nested scripts already use sha256-derived names; keep them.
- The runtime resolves the file from (module path, script name), not from the bare name.

### Acceptance

- New integration test: two modules with a same-named script and different bodies; each call runs its own body; the failing one fails the run.
- New test: same-named scripts with different `use` clauses; each body sees only its own granted variable.
- Existing script tests, `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- `docs/architecture.md` describes the new file naming. CHANGELOG entry under Unreleased.

## Fail the prompt step when the agent backend dies from a signal

Completed: 2026-11-15

Source: code audit 2026-11-15. Reproduced with fake `claude`, `cursor-agent` and custom agent binaries.

### Current behavior

`src/runtime/kernel/prompt-backends.ts` settles with `code ?? exitCode ?? 0` (around lines 322 and 347). A process killed by a signal reports `code === null`, so the status becomes 0. An agent that prints partial output and is then OOM-killed passes the prompt step with truncated text. Retry and `recover` never run.

Script steps already handle this correctly (`typeof code === "number" ? code : 1`).

### Required behavior

- Capture the signal from the `exit` / `close` event for the claude, cursor and custom backends.
- `code === null` is a failure with a message that names the signal, for example `agent backend killed by SIGKILL`.
- Exception: the watchdog's completion-grace path, which kills a backend that already produced its final result, keeps reporting success.

### Acceptance

- Unit tests through the `_backendSpawn` seam: for each of the three backends, `close(null, "SIGKILL")` after partial output gives a non-zero status and an error naming the signal.
- Test that the completion-grace kill still returns status 0.
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Write inbox events through the audit-chain emitter

Completed: 2026-11-15

Source: code audit 2026-11-15. Reproduced with `examples/agent_inbox.jh`.

### Current behavior

`RuntimeEventEmitter.serializeAndAppend` (`src/runtime/kernel/runtime-event-emitter.ts`) adds `prev_hash` to every journal line and advances the hash chain. The runtime bypasses it for `INBOX_ENQUEUE`, `INBOX_DISPATCH_START` and `INBOX_DISPATCH_COMPLETE`: `node-workflow-runtime.ts` calls `appendRunSummaryLine` directly (around lines 1161, 1531, 1552). Those lines have no `prev_hash`.

Any run that uses `send` exits 0 and then fails `verifyRunJournal` with `expected prev_hash …, got undefined`. Per `docs/architecture.md`, `jaiph serve` then lists the run as failed/tampered, `GET /runs/{id}/events` returns `409 E_TAMPERED`, and OTLP/Sentry export is skipped.

### Required behavior

- The emitter is the only writer of `run_summary.jsonl`. Add an emitter method for inbox events that goes through `serializeAndAppend`.
- `appendRunSummaryLine` is no longer exported from `src/runtime/kernel/emit.ts` (or is only reachable from the emitter).
- Inbox line content is unchanged apart from the added `prev_hash`.

### Acceptance

- `src/runtime/kernel/node-workflow-runtime.audit-chain.test.ts`: a workflow with a channel, `send` and a route, run with a chain key; `verifyRunSummaryChain(...).ok` is true.
- A grep-style test: no file except the emitter calls `appendRunSummaryLine`.
- `integration/run-summary-jsonl.test.ts` and the inbox e2e scripts stay green. `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Validate lockfile entries and lib names in jaiph install

Completed: 2026-11-15

Source: code audit 2026-11-15. Reproduced.

### Current behavior

All in `src/cli/commands/install.ts`:

- Restore builds `libDir: join(libsDir, e.name)` from `.jaiph/libs.lock` without validating `e.name`. A lock entry `{"name":"../../../victim", …}` plus `jaiph install --force` recursively deletes that directory outside the workspace and clones attacker content into it. Without `--force` it writes into any path that does not exist yet.
- Lock `url` values skip `assertAllowedRemoteScheme`, so `http://` and `git://` are accepted on restore.
- `readLockFile` casts `JSON.parse` output to `LockFile` with no shape check.
- `deriveLibName("https://host/you/lib/")` returns `""`, so `libDir === libsDir`. With `--force` this deletes every installed lib and writes a lock entry with an empty name. A URL ending in `/..` targets `.jaiph` itself.
- The pin check is `spec.expectedCommit && commit && commit !== …`. When `git rev-parse` fails, `commit` is empty and the pin is skipped.
- `git clone … <url> <libDir>` has no `--` separator, and a url or ref that starts with `-` is not rejected.
- `jaiph install name@v2` when the lib directory already exists prints "skipping" but rewrites the lock entry to `version: v2` with the old commit. A later clean restore fails with a commit mismatch.

### Required behavior

- One validation function for a lib name, used by the registry path, the URL-derived path and the lock path: it must match the existing `REGISTRY_NAME_REGEX`. After `join`, assert `dirname(libDir) === libsDir`.
- `readLockFile` checks shape: `libs` is an array; each entry has string `name`, `url`, and optional string `version`, `commit`, `signature`. A bad lockfile is an error that names the entry, and nothing is deleted or cloned.
- Lock urls go through `assertAllowedRemoteScheme`.
- `deriveLibName` strips trailing slashes; an empty or invalid derived name is an error.
- When `expectedCommit` is set and the cloned commit cannot be read, the install fails.
- Reject a url or ref that starts with `-`; pass `--` before positional arguments to git.
- A skipped lib keeps its existing lock entry unchanged.

### Acceptance

- Unit tests with the injectable runner: lock names `../x`, `a/b`, `""`, `.`, `..` are rejected and no path outside `.jaiph/libs/<name>` is removed or created (assert with a sentinel directory beside the workspace).
- `jaiph install --force https://host/you/lib/` installs to `libs/lib`; `https://host/you/` style inputs that derive an invalid name fail and leave other libs in place.
- Lock entry with `http://` url is rejected.
- Pin set and unreadable HEAD fails the install.
- Url `--upload-pack=x` and ref `-x` are rejected; the git argv contains `--` before the url.
- Skip path leaves the lock file byte-identical.
- `npm test` passes. `docs/` install page states the name rule. CHANGELOG entry under Unreleased.

## Scope MCP-over-HTTP in-flight calls to the caller

Completed: 2026-11-15

Source: code audit 2026-11-15. Reproduced against the handler.

### Current behavior

`ServeHandler` (`src/cli/serve/handler.ts`) holds one `McpServer` (`src/cli/shared/mcp-server.ts`) for all HTTP clients. `McpServer.inFlight` is a map keyed only by the client-chosen JSON-RPC id. `handleCancelled` looks up `params.requestId` and calls `cancelRun` with no principal check. `handleMcp` requires a capability only for `tools/call` and `tools/list`, so `notifications/cancelled` needs none.

- In OIDC mode, a caller with a valid token and no scopes can POST `{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}` and kill another principal's run. Ids are guessable. `docs/cli.md` promises that a principal may cancel only runs it created.
- In any mode, two concurrent `tools/call` requests with the same id overwrite each other's entry. The first to finish deletes it; the other loses progress notifications and cannot be cancelled. An SSE disconnect cancels by id and can kill the wrong call.

### Required behavior

- Over HTTP, in-flight calls are tracked under a server-generated key, or under (principal, id). Two calls with the same client id are independent.
- `notifications/cancelled` over HTTP cancels only a call owned by the same principal and requires the `cancel` capability. Otherwise it is a no-op (still 202).
- An SSE disconnect cancels exactly the call of that request, through a captured handle, not by id lookup.
- stdio MCP behaviour is unchanged.

### Acceptance

- Handler test with two principals: B's `notifications/cancelled` for A's request id does not cancel A's run; A's own cancel does.
- A principal without the `cancel` capability cannot cancel its own call through `/mcp`.
- Two concurrent same-id calls both complete with their own results, and cancelling one leaves the other running.
- SSE hang-up on one of two same-id calls cancels only that one.
- `integration/mcp-server.test.ts`, `integration/serve-server.test.ts`, `integration/serve-auth.test.ts` pass. `docs/cli.md` / `docs/mcp.md` state the rule. CHANGELOG entry under Unreleased.

## Reject cross-origin and wrong-Host requests in jaiph serve

Completed: 2026-11-15

Source: code audit 2026-11-15. `/mcp` accepting `text/plain` was reproduced.

### Current behavior

The default `jaiph serve` binds `127.0.0.1` with auth off. No code under `src/cli/serve` reads the `Origin` or `Host` header. `handleMcp` in `handler.ts` does not check `Content-Type`; REST routes return 415 only when the body is non-empty.

Any web page the developer opens can run `fetch("http://127.0.0.1:5247/mcp", {method:"POST", mode:"no-cors", body:'{"jsonrpc":"2.0","id":1,"method":"tools/call",…}'})`. This is a simple request with no preflight, and the workflow runs with attacker-chosen arguments. A def with no parameters can also be started with an empty-body `POST /{name}`. With DNS rebinding the page can read `/runs`, events and artifacts too. The MCP Streamable HTTP spec requires Origin validation for this reason.

### Required behavior

- If an `Origin` header is present and is not the server's own origin or in an allowlist, respond 403 with a JSON error. Add an allowlist setting (`JAIPH_SERVE_ALLOWED_ORIGINS`, comma separated; document it in `docs/env-vars.md`, which has a parity gate against `src/`).
- When bound to a loopback address, the `Host` header must be `localhost`, `127.0.0.1` or `[::1]` with the bound port; otherwise 403. When bound to a non-loopback address, add an optional `JAIPH_SERVE_ALLOWED_HOSTS` and skip the check when unset.
- `POST /mcp` and every REST `POST` require `Content-Type: application/json` (parameters allowed), including bodyless POSTs; otherwise 415.
- `/healthz`, `/docs`, `/openapi.json` and the embedded Swagger assets keep working from the same origin. Requests with no `Origin` (curl, MCP clients) keep working.

### Acceptance

- Handler tests: `Origin: https://evil.example` on `/mcp` and on `POST /{name}` gives 403; an allowlisted origin passes; same-origin passes; no `Origin` passes.
- `Host: evil.example:5247` on a loopback bind gives 403; `localhost:<port>` and `127.0.0.1:<port>` pass.
- `Content-Type: text/plain` on `/mcp` gives 415; a bodyless `POST /{name}` without the JSON content type gives 415.
- Swagger UI "try it out" still works (existing serve tests and any docs e2e pass).
- `docs/serve.md` (or the serve section in `docs/cli.md`) documents the checks. CHANGELOG entry under Unreleased with a breaking-change note for bodyless POSTs.

## Keep the audit-chain key out of the workflow leader's environment

Completed: 2026-11-15

Source: code audit 2026-11-15. Reproduced on macOS.

### Current behavior

`jaiph run` puts `JAIPH_CHAIN_KEY` into the environment of the workflow leader (`src/cli/commands/run.ts` around line 150, `src/runtime/kernel/workflow-launch.ts`). The runtime scrubs it from script and prompt child envs, but a child of the same user can read the parent's exec-time environment: a script running `ps eww -p $PPID` (or reading `/proc/$PPID/environ` on Linux) prints `JAIPH_CHAIN_KEY=…` and the backend credentials such as `ANTHROPIC_API_KEY`.

The script also has `JAIPH_RUN_DIR`, so it can forge a journal that verifies. This contradicts `docs/artifacts.md` ("a per-run secret the audited program never sees"), `docs/architecture.md`, and `docs/env-vars.md` ("agent credentials never reaches a script").

### Required behavior

- The chain key reaches the leader the same way `--env` grant values do today (`src/runtime/kernel/env-grant-file.ts`: a `0600` file in a `mkdtemp` directory, read once at start and removed), or over an inherited pipe. It is never in any process's exec-time environment.
- All three launch paths do this: `jaiph run`, `jaiph run --raw`, and the serve/MCP launcher in `src/cli/shared/workflow-call*.ts`.
- Backend credentials: either hand them over the same way, or change the three docs pages to say plainly that a script running as the same OS user can read the leader's environment and that the credential scrub is not a security boundary without OS isolation. Pick the file handover if it is small; otherwise fix the docs and say so in the task report.

### Acceptance

- New e2e test: a script step prints the environment of `$PPID` (`ps eww` on macOS, `/proc/$PPID/environ` on Linux); output does not contain `JAIPH_CHAIN_KEY`.
- The journal of that run still verifies.
- The key file is gone after the leader starts (test asserts the path does not exist during a step).
- Docs match the chosen credential behaviour. `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Kill the whole process tree on step idle-kill and prompt watchdog

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced.

### Current behavior

`killProcessTree` in `src/runtime/kernel/portability.ts` calls `process.kill(-pid, signal)`, which works only when the child is a process-group leader. Script children (`node-workflow-runtime.ts`, the script spawn) and agent backends (`prompt-backends.ts`) are spawned without `detached: true`, so the call throws ESRCH and falls back to killing the single pid.

With `JAIPH_STEP_IDLE_KILL_SEC=1`, `script hang = 'sleep 47; echo never'` fails as expected, but `sleep 47` survives with ppid 1 after the run exits. A timed-out agent's tool subprocesses and MCP servers keep running and can keep changing the workspace. The watchdog comment "Terminate the backend and any descendants" is false on POSIX.

### Required behavior

- On POSIX, script and backend children are spawned in their own process group.
- The leader tracks those group ids. On SIGINT/SIGTERM and on run timeout it signals every live child group, so Ctrl-C behaviour stays the same (today it works only because children share the leader's group).
- Idle-kill and the prompt watchdog kill the child's whole group.
- Windows behaviour is unchanged.

### Acceptance

- Real-process test: a script backgrounds a grandchild that writes its pid to a file, then hangs; after idle-kill the grandchild pid is dead.
- Same for a fake agent backend under the prompt watchdog.
- `integration/signal-lifecycle.test.ts` still passes; add a case where SIGINT to `jaiph run` kills a grandchild of a script step.
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Unblock a stdin pipeline when the downstream stage stops reading

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced.

### Current behavior

In `node-workflow-runtime.ts` the script spawn tees upstream stdout into a `handoff` PassThrough and pipes it into the next stage's stdin (around lines 2343–2355 and 2411–2418). The upstream stdout is paused when `handoff` is full and resumed only on `drain`. If the consumer exits early or fails to spawn, nothing reads `handoff` and the producer blocks forever.

`const first = stdin gen() -> sink()` with `sink = 'head -c 10'` and a 5 MB producer hangs until `JAIPH_RUN_TIMEOUT`, which is unset by default, so effectively until the 3600 s idle kill. A sink whose shebang interpreter does not exist hangs the same way.

### Required behavior

- When the downstream stdin closes, errors (EPIPE) or the downstream fails to spawn, the upstream stops being back-pressured: either it keeps draining to its `.out` capture only, or its stdout is destroyed so it receives SIGPIPE. Choose one and document it in `docs/language.md` next to the `stdin` pipeline section.
- `handoff` is ended on idle-kill.
- The step result of each stage is settled exactly once.

### Acceptance

- Test: producer larger than 64 KB with a consumer that reads 10 bytes and exits; the pipeline settles within 5 seconds.
- Test: consumer with a missing interpreter; the pipeline fails within 5 seconds with the spawn error.
- Existing pipeline tests and e2e pass. CHANGELOG entry under Unreleased.

## Keep the current-def context per async branch

Completed: 2026-11-16

Source: code audit 2026-11-15. Sender misattribution reproduced.

### Current behavior

`NodeWorkflowRuntime.defCtxStack` (`node-workflow-runtime.ts`, field near line 251) is one array shared by all `async` branches. The frame stack is already isolated per branch with `AsyncLocalStorage`; this one is not. A branch's `pop()` removes whatever is on top, and "current def" is read from the top (lines near 1106, 2530, 2631).

`async fast(); async slow()` where `slow` sleeps and then sends: the receiver gets `sender="fast"` and the journal's `INBOX_ENQUEUE.sender` is `fast`. By reading, `resolveRecoverLimit` and `resolveConfigAgentModel` can apply another branch's def-level `run.recover_limit` or `agent.model`.

### Required behavior

The def context is per async branch: store it in `AsyncLocalStorage` alongside the frame stack, or carry it in `Scope`. Channel route lookup still walks the enclosing defs of the sending branch.

### Acceptance

- Test: two async defs, one slow sender; `sender` in the dispatched message and in the journal is the sending def.
- Test: two async defs with different def-level `agent.model` (and `run.recover_limit`), each interleaved with a sleep; each prompt/recover uses its own def's value (assert through the mock backend / emitted events).
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Capture only the final answer from a multi-turn agent stream

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced on a synthetic stream only; step 1 below confirms the real shape.

### Current behavior

`src/runtime/kernel/stream-parser.ts`: every `text_delta` is appended to `state.final` (around line 132), and the terminal `result` event is ignored once any delta was seen. For a claude stream with narration, a tool call and then the answer, the captured value is `"I'll inspect the repo first.APPROVED"`. `if verdict == "APPROVED"` is then false. `returns` schemas usually survive because `extractJson` scans from the end.

### Required behavior

1. Record a real multi-turn stream from the pinned claude CLI (`claude -p --output-format stream-json --include-partial-messages` with a prompt that forces one tool call) and commit it as a fixture under `test-fixtures/`. Do the same for cursor if its stream has turns. If the real stream shows the bug does not occur, report that and add the fixture as a regression test only.
2. The captured value is the text of the last assistant turn: prefer the terminal `result` text when the stream has one; otherwise reset `state.final` when a new assistant message starts.
3. The live progress stream still shows all turns.

### Acceptance

- `stream-parser.test.ts`: the real multi-turn fixture yields only the final turn's text.
- Single-turn fixtures are unchanged.
- `npm test` passes. CHANGELOG entry under Unreleased.

## Apply prompt timeouts to the codex backend

Completed: 2026-11-16

Source: code audit 2026-11-15. Confirmed by reading.

### Current behavior

`src/runtime/kernel/prompt-codex.ts` uses `http(s).request` with no timeout. `installPromptWatchdog` applies only to subprocess backends, so `JAIPH_PROMPT_IDLE_TIMEOUT_SECONDS` and `JAIPH_PROMPT_MAX_SECONDS` are ignored for codex. An endpoint that accepts the connection and stalls mid-stream hangs the run. `res.on("end")` returns status 0 even when `[DONE]` or a `finish_reason` never arrived.

### Required behavior

- The idle timeout resets on each received chunk and destroys the request when it fires. The max timeout is absolute. Both produce the same failure text as the subprocess backends.
- A stream that ends without `[DONE]` or a `finish_reason` is a failure.
- The run's abort signal destroys the request.

### Acceptance

- Test with a local HTTP server that sends headers and one chunk, then stalls: the prompt fails within the configured idle timeout.
- Test with a server that streams slowly forever: fails at the max timeout.
- Test with a server that closes after one chunk and no `[DONE]`: non-zero status.
- `docs/env-vars.md` rows for both variables no longer exclude codex. CHANGELOG entry under Unreleased.

## Do not copy the Claude config directory into the run directory

Completed: 2026-11-16

Source: code audit 2026-11-15. Confirmed by reading.

### Current behavior

`src/runtime/kernel/prompt-claude.ts` (around lines 82–98): when `<config>/session-env` is not writable, it runs `cpSync(configuredDir, <JAIPH_RUN_DIR>/claude-config, { recursive: true })`. With a read-only `~/.claude`, every run copies credentials, settings and all project history into `.jaiph/runs/<run>/claude-config`. That directory is never cleaned, every script can read it through `JAIPH_RUN_DIR`, `jaiph serve` can list it as artifacts, and CI commonly uploads run directories.

### Required behavior

- Copy only the files claude needs to authenticate and start (credentials and settings files; find the minimal set by test) into a `0700` directory created with `mkdtemp` under the OS temp dir.
- Remove that directory when the run ends, including on failure and signal.
- Nothing from the Claude config lands under the run directory.

### Acceptance

- Test: unwritable config dir containing a fake `.credentials.json` and a large `projects/` tree; after the prompt step nothing named `claude-config` or `.credentials.json` exists under the run dir, `projects/` was not copied anywhere, and the temp directory has mode `0700`.
- Test: the temp directory is removed at run end.
- The existing test near `prompt.test.ts:549` is updated to the new path. CHANGELOG entry under Unreleased.

## Store async handles out of band

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced.

### Current behavior

Async handles live in `scope.vars` as strings with the prefix `__JAIPH_HANDLE__`; `isHandle` in `node-workflow-runtime.ts` is `value.startsWith(HANDLE_PREFIX)`. A script that prints `__JAIPH_HANDLE__1`, captured into `x`, makes `${x}` resolve to async handle 1's result, or fails with "invalid async handle". Untrusted script or agent output can swap its value for another step's result.

### Required behavior

A captured string is never interpreted as a handle. Keep handles in a separate structure (for example a `Map` from variable name to handle per scope, or a tagged value type instead of `string`). Do not fix this with an unguessable prefix.

### Acceptance

- Test: a script prints `__JAIPH_HANDLE__1` while an async handle 1 exists; the captured variable interpolates to the literal text.
- Existing async tests and e2e pass. CHANGELOG entry under Unreleased.

## Harden serve request handling: bad percent-encoding, non-ASCII file names, reserved def names

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced or confirmed by reading.

### Current behavior

All in `src/cli/serve/handler.ts` unless noted:

- `decodeURIComponent` is unguarded on route segments (around lines 341–378). `GET /runs/%E0%A4%A` or `POST /%` throws `URIError`, which returns 500 `E_INTERNAL` and logs an operator error per request.
- Artifact download builds `Content-Disposition: … filename="${basename}"` (around line 754). Node throws `ERR_INVALID_CHAR` for names such as `报告.txt`, emoji or control characters, so a listed artifact always returns 500. Backslashes are not escaped.
- A def or file named `runs`, `defs`, `mcp`, `healthz`, `docs` or `openapi.json` is advertised in OpenAPI, but `POST /runs` hits the list route and returns 405.
- `X-Correlation-Id` is stripped of CR/LF only (around line 292). A value like `x principal=operator` forges a key=value pair in the audit log line built in `src/cli/shared/server-log.ts`.
- Artifact download checks containment with `realpathSync` + `statSync` and then reopens the file by path (`src/cli/serve/runfiles.ts`). A running step can swap the final component for a symlink between check and open.

### Required behavior

- One safe-decode helper; a malformed segment is 404 (run/def lookup) with the normal JSON error shape and no operator error log.
- `Content-Disposition` carries an ASCII fallback `filename=` (with `"` and `\` escaped or replaced) and an RFC 5987 `filename*=UTF-8''…`.
- Tool derivation (`src/cli/shared/mcp-tools.ts`) rejects a def whose REST name collides with a reserved route, at `jaiph serve` startup, with an error naming the def and the reserved name. MCP stdio is unaffected.
- The correlation id is restricted to a safe charset (for example `[A-Za-z0-9._:-]`, max 128 chars); other values are replaced by a generated id.
- The artifact file is opened once (with `O_NOFOLLOW` where available), `fstat` on the descriptor decides size and file type, and the stream reads from that descriptor.

### Acceptance

- `GET /runs/%zz` and `POST /%` return 404, and the test's log sink has no error-level line.
- Downloading an artifact named `报告.txt` and one named `a"b\c.txt` returns 200 with a parseable header.
- `jaiph serve` on a file exporting `def runs()` fails at startup with the stated error.
- A correlation id containing spaces or `=` does not appear verbatim in the audit line.
- Test that swaps the artifact for a symlink to a file outside the run dir after resolution (inject a hook between resolve and open) does not serve the outside file.
- `integration/serve-server.test.ts` passes. CHANGELOG entry under Unreleased.

## Close serve auth edge cases

Completed: 2026-11-16

Source: code audit 2026-11-15. Confirmed by reading `src/cli/serve/auth.ts`.

### Current behavior

- `JAIPH_SERVE_TOKEN=""` (for example from an unset `${VAR}` in a compose file) is falsy at `if (config.token)` and silently selects open mode on loopback.
- JWT verification passes no `requiredClaims`, so a signed token with no `exp` is accepted forever.
- `discoverJwksUri` has no request timeout, does not check that the discovery document's `issuer` equals the configured issuer, and accepts a non-https `jwks_uri`.
- The bearer scheme is matched with a case-sensitive `/^Bearer\s+/`; RFC 7235 schemes are case-insensitive, so `bearer x` gets 401.

### Required behavior

- `JAIPH_SERVE_TOKEN` set to an empty string is a startup error with a clear message.
- OIDC tokens must carry `exp`.
- Discovery has a timeout (10 s), requires `issuer` to match, and requires an `https:` `jwks_uri` unless the issuer itself is `http://localhost` / `http://127.0.0.1` (tests).
- The scheme match is case-insensitive.

### Acceptance

- Unit tests for each bullet: empty token fails startup; token without `exp` is 401; discovery with mismatched issuer, http `jwks_uri`, or a stalled server fails startup; `bearer <token>` authenticates.
- `integration/serve-auth.test.ts` passes. `docs/` auth section updated. CHANGELOG entry under Unreleased.

## Bound memory in the serve event follower and run-dir lookup

Completed: 2026-11-16

Source: code audit 2026-11-15. Confirmed by reading.

### Current behavior

- `readNewLines` in `src/cli/serve/runfiles.ts` (around lines 148–170) allocates `Buffer.alloc(size - offset)`; on the first poll the offset is 0, so the whole journal is read synchronously, converted to a string and split. The comment says no poll loads the whole file.
- The SSE writer ignores the return value of `res.write` (`src/cli/serve/server.ts` around line 100), so a client that does not read makes the server buffer without limit.
- `runDirFor` caches only hits. For a run with no directory (spawn failure, or before the journal exists), every `/events` or `/artifacts` request and every 250 ms SSE poll calls `findRunDir`, which `readFileSync`s every journal in the tree to read its first line (`src/cli/shared/errors.ts` around lines 230–262).
- On startup, `src/cli/serve/run-store.ts` loads every run directory with no cap, and stamps any journal without `run.json` as `interrupted`, writing a `run.json` into it. That includes runs made by plain `jaiph run` and runs of a still-live process in the same workspace.

### Required behavior

- The follower reads in bounded chunks (64 KB) and waits for `drain` before reading more.
- `findRunDir` reads only the first line (bounded bytes) of each journal, and misses are negative-cached for terminal runs.
- Startup reconciliation only touches run directories that this server created (they already have a `run.json`, or carry a marker written at launch) and applies the retention cap while loading.

### Acceptance

- Test: follower over a 50 MB journal; the largest single read is at most 64 KB (inject the fs read function or measure through a seam).
- Test: a writer that returns `false` from `write` stops further reads until `drain`.
- Test: a terminal run with no directory triggers one tree scan across many requests.
- Test: a run directory created by `jaiph run` (no `run.json`) is not modified by serve startup.
- `integration/serve-restart.test.ts` passes. CHANGELOG entry under Unreleased.

## Pass call arguments to the runtime as typed values

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced.

### Current behavior

The parser produces typed `Arg[]` for a call. `argsToRuntimeString` (`src/parse/core.ts`) joins them into one string, and the runtime re-tokenises that string: `resolveArgsRaw` in `node-workflow-runtime.ts` (around line 1598) feeds it to `parseArgTokens` in `src/runtime/kernel/runtime-arg-parser.ts`, a whitespace-and-quote tokenizer. There are 14 `argsToRuntimeString(` call sites in the runtime. `docs/architecture.md` says no downstream consumer re-parses call arguments.

Bugs from the round trip:

- `show("", "b")` delivers one argument: the empty literal is dropped by `if (cur.length > 0)`. `const e = ""; show(e, "b")` delivers two.
- `INLINE_CAPTURE_RE` is defined twice (`node-workflow-runtime.ts` near line 850 and `src/parse/validate-string-content.ts` near line 102) with different call parsers behind each.

### Required behavior

- The runtime evaluates `Arg[]` directly: one resulting argv element per `Arg`, nested calls through the existing nested-call path.
- Delete `argsToRuntimeString`, `parseArgTokens` and `commaArgsToInterpolated` when nothing else uses them (match-arm bodies still use a string form today; if they still need a string parser after this task, keep the minimum and say so in the report).
- One inline-capture scanner, exported from `src/parser.ts`, used by both the validator and the runtime.

### Acceptance

- Regression tests: `show("", "b")` delivers two arguments, the first empty; arguments containing spaces, quotes, commas, `)` and `${…}` arrive byte-exact; a nested call argument still works.
- No behaviour change elsewhere: run a before/after differential (old `dist` vs new `dist`) over every `.jh` in `examples/`, `e2e/`, `test-fixtures/` and `.jaiph/` comparing the argv the runtime would pass, and report the diff count; the only allowed diffs are empty-string arguments.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass. `docs/architecture.md` is accurate. CHANGELOG entry under Unreleased.

## Parse match-arm bodies into a typed AST node

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced.

### Current behavior

`MatchArmDef.body` is a `string` (`src/types.ts` around line 40). The parser classifies the body from tokens (`src/parse/match-arms.ts` around lines 127–160) and then discards the classification. Six places re-classify the string with regexes:

- runtime: `node-workflow-runtime.ts` around lines 898–929 (`startsWith("fail ")`, `/^([A-Za-z_][A-Za-z0-9_.]*)\(([^)]*)\)\s*$/`)
- validator: `src/transpile/validate-match.ts` around line 39
- graph: `src/graph/build.ts` around line 138
- progress tree: `src/cli/run/progress.ts` around line 142
- test runner: `src/runtime/kernel/node-test-runner.ts` around line 73
- test parser: `src/parse/tests.ts` around line 76

All three of these pass `jaiph compile`:

- `"a" => nope_missing("x")` fails only at run time with `Unknown run target: nope_missing`.
- `"a" => echoit("p)q")` does not run the script; the arm returns the literal text `echoit("p)q")` and the run passes, because the runtime regex `[^)]*` disagrees with the parser.
- `"a" => show("x, y", "z")` passes `x y` as the first argument (the comma is lost). The same call outside a match passes `x, y`.

### Required behavior

- The arm body is a typed sum built once in the parser, for example `{ kind: "fail"; message } | { kind: "value"; expr }`, reusing the existing call / literal / variable expression shapes.
- The validator resolves the callee and checks arity through the same path as any other call (`E_VALIDATE` for an unknown def or script).
- The runtime evaluates the expression through its normal expression/call path. Graph, progress tree, test runner and test parser switch on `kind`.
- The formatter output is unchanged.

### Acceptance

- The three cases above are regression tests: unknown callee is `E_VALIDATE` at compile time; `echoit("p)q")` runs the script with argument `p)q`; `show("x, y", "z")` passes `x, y`.
- A grep-style test: no regex or `startsWith` classification of an arm body outside `src/parse/`.
- `src/format/roundtrip.test.ts`, `integration/format-roundtrip.test.ts`, `src/parse/parse-match.test.ts`, `parse-compact-match.test.ts` pass; golden ASTs are updated deliberately and the diff is limited to match arms.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Reject expressions on the right side of const

Completed: 2026-11-16

Source: code audit 2026-11-15. Reproduced with the built CLI.

### Current behavior

A bare `const` right-hand side is stored verbatim as text. Each of these compiles and `jaiph run` passes:

- `const r = "a" + a` — `r` is the literal text `"a" + a`.
- `const x = await h()` — `x` is the literal `await h()`; `h` is never called.
- `const q = "a" > out.txt` — `q` is the literal text; no file is written.

`docs/grammar.md` (around line 233) lists `bash_value_expr` as a `const_rhs` alternative, but that nonterminal is defined nowhere. `docs/language.md` says "bare token. Stored verbatim."

An LLM that writes concatenation, `await` or a redirect gets a green compile and a green run with wrong data.

### Required behavior

- A bare right-hand side is a single token: a number, or an identifier-like word with no whitespace. Everything else must be one of the existing forms (quoted string, `"""` block, call, prompt, match, inline script, and so on).
- Rejected with `E_PARSE` at the column of the first offending character:
  - quoted string followed by more text → `unexpected content after string; use "${name}" interpolation to build strings`
  - `await …` → `"await" is not a keyword; call the def directly: name(...)`
  - anything else with whitespace or an operator → `invalid const value; expected a string, number, call, prompt, match, or script`
- `docs/grammar.md`: remove or define `bash_value_expr` so every nonterminal used is defined.

### Acceptance

- The three inputs are in `test-fixtures/compiler-txtar/parse-errors.txt` with the messages above; snapshot refreshed.
- A test that every nonterminal referenced in the EBNF blocks of `docs/grammar.md` is defined there.
- Every `.jh` in `examples/`, `e2e/`, `.jaiph/` and `test-fixtures/` valid cases still compiles (fix sources that relied on the old behaviour, except under `.jaiph/`: list those in the report instead).
- `npm test` and `bash e2e/test_all.sh` pass. `docs/language.md` updated. CHANGELOG entry under Unreleased as a breaking change.

## Support string enums and arrays of records in prompt returns schemas

Completed: 2026-11-27

Source: Jaiph Factory contract design, 2026-11-27. The factory's stage flows want every agent step to return a typed result through `prompt … returns "{…}"`, but today's schema is too flat for their real outputs.

### Current behavior

A `returns` schema is a flat `{ field: type, … }` with `string`, `number` or `boolean` fields (`docs/language.md`, "`prompt` — agent interaction" and "Named prompts"; parsed in `src/parse/prompt.ts`). Two common needs do not fit:

- A field that must be one of a few words, such as a review verdict, can only be `string`. Every caller then re-validates the value by hand, and a typo from the agent (`aprove`) passes the schema.
- A list of records, such as the files and line ranges an agent cites, has to travel as a JSON string inside a `string` field, so the caller parses it again and the schema says nothing about its shape.

### Wanted

1. **String enums.** A field type written as a union of string literals, for example `status: "approve" | "reject" | "unsure"`. The returned value must be exactly one of the literals; anything else is a deterministic post-processing failure (not a transport retry), with an error that names the field, the value and the allowed literals.
2. **Arrays of records.** A field type written as `[ { … } ]` with the same field types inside (string, number, boolean, string enum), for example `key_changes: [{ path: string, start: number, end: number, note: string }]`. One level of nesting is enough; records inside records are out of scope.
3. **Access.** `result.status` works as today and compares in `if` / `match` as a string. An array field is passed on as its JSON text (to a script, `return`, interpolation, or as a call argument), so existing code that treats it as a string keeps working. `result.key_changes.path` and indexing are out of scope.
4. **Prompt instruction.** The schema text the runtime adds to the prompt (telling the agent what JSON to return) describes enums and arrays in plain words, so agents produce them reliably.
5. **Docs.** `docs/language.md` (the `returns` rows for steps and named prompts) and `docs/grammar.md` (the `returns_schema` description, which stays a double-quoted string) describe both types with one example each.

### Acceptance criteria

- A schema with an enum field accepts each listed literal and rejects any other value with an error naming the field, the value and the allowed literals; that rejection does not trigger the transport retry backoff.
- A schema with an array-of-records field accepts a JSON array of matching objects (including an empty array), and rejects a non-array, a record missing a declared field, or a field of the wrong type, each with an error naming the path (for example `key_changes[2].start`).
- Enum fields inside array records are validated the same way.
- `result.field` for an enum compares in `if` and `match`; an array field interpolates and passes to a script as its JSON text.
- Malformed schemas (an empty union, `"a" |`, a nested `[[…]]`, a record inside a record) are `E_PARSE` at compile time with a message that says what to change.
- Existing flat schemas behave exactly as before (the current `returns` tests pass unchanged).
- Every bullet above has a test that fails when the behavior is broken; `docs/language.md` and `docs/grammar.md` examples compile.

## Describe MCP tool parameters from def comments

Completed: 2026-11-27

Source: code audit 2026-11-15. Confirmed with a live `tools/list`.

### Current behavior

`src/cli/shared/mcp-tools.ts` (around lines 54–60) emits `{ "type": "string" }` for every parameter, all required, with no per-parameter description. An exported def with no comment gets the description `Run the "explode" def from tools.jh.` The repo's own hub (`.jaiph/main.jh`) explains parameters in free-text comments and uses the convention "optional args use \"\"". The OpenAPI document (`src/cli/serve/openapi.ts`) has the same gap.

### Required behavior

- In the comment block directly above an exported def, a line of the form `# name: text` where `name` is one of the def's parameters becomes `properties[name].description` in the MCP input schema and the OpenAPI request schema. Those lines are removed from the tool description; the rest of the comment stays the description.
- `jaiph mcp` and `jaiph serve` print one warning to stderr at startup for each exported def with no comment, and for each parameter with no description. No warning in `jaiph run`.
- No change to required-ness or types.

### Acceptance

- `src/cli/shared/mcp-tools.test.ts`: comment with two `# name: text` lines gives two parameter descriptions and a tool description without those lines; a `# other: text` line that names no parameter stays in the description.
- OpenAPI unit test for the same def.
- Test that the warning is printed once per undocumented def by `jaiph mcp` and not by `jaiph run`.
- `docs/mcp.md` and `docs/jaiph-skill.md` document the comment form (`npm run build` to refresh `src/runtime/embedded-assets.ts`). CHANGELOG entry under Unreleased.

## Fix AGENT.md test paths and CLI usage drift

Completed: 2026-11-27

Source: code audit 2026-11-15.

### Current behavior

- `AGENT.md` says cross-cutting tests live in `test/*.test.ts`, new ones "go in `test/`", and lists `node --test dist/test/*.test.js`. Neither `test/` nor `dist/test/` exists. The real location is `integration/*.test.ts`, compiled to `dist/integration/`. A worker following the file creates a tree nothing runs, or runs a glob that matches nothing and reports success.
- `src/cli/shared/usage.ts`: the synopsis shows `jaiph test [path]` and "Shared flags (jaiph run, jaiph serve, jaiph mcp)", but `jaiph test` accepts `--env` (`src/cli/commands/test.ts`). The `jaiph install [--force] …` synopsis omits `--allow-unpinned`. `docs/cli.md` (around lines 116–118 and 221) has the same omissions.

### Required behavior

- `AGENT.md` names `integration/*.test.ts` and `node --test dist/integration/*.test.js`, and lists `npm test`, `npm run lint`, `npm run arch:check`.
- Usage text and `docs/cli.md` show `--env` for `jaiph test` and `--allow-unpinned` for `jaiph install`.

### Acceptance

- Extend `integration/factory-code-philosophy.test.ts` (it already reads `AGENT.md`), or add a sibling test: every backticked repo-relative path in `AGENT.md` exists (glob patterns must match at least one file).
- A test that every flag a command's parser accepts appears in that command's synopsis line in `usage.ts`.
- `npm test` passes.

## Turn the lint cap exemptions into a ratchet

Completed: 2026-11-27

Source: code audit 2026-11-15.

### Current behavior

`eslint.config.mjs` turns `max-lines` (cap 400) and the runtime-import cap (8) `"off"` for three files with a "do not extend" comment. `src/eslint-caps.test.ts` only checks which files are exempt, not their size. Since the exemption was added, `src/runtime/kernel/node-workflow-runtime.ts` grew from 1698 to 2153 counted lines.

Measured today (counted lines / runtime import sources): `node-workflow-runtime.ts` 2153 / 25, `src/cli/serve/handler.ts` 587 / 13, `src/cli/commands/run.ts` 480 / 24. The numbers in the override comments are stale.

### Required behavior

- Replace `"off"` with per-file maxima equal to today's measured values (re-measure at implementation time).
- The caps test asserts, for each exempt file, that the configured maximum equals the measured value, so a split must lower the number in the same change and growth fails lint.
- `docs/agent-analyzability.md` describes the ratchet.

### Acceptance

- `npm run lint` passes unchanged.
- Adding one counted line or one import source to an exempt file fails lint (test with a synthetic copy, as the existing caps tests do).
- A configured maximum above the measured value fails `src/eslint-caps.test.ts`.

## Extract script subprocess execution from the workflow runtime

Completed: 2026-11-27

Source: code audit 2026-11-15. No behaviour change.

### Current behavior

`src/runtime/kernel/node-workflow-runtime.ts` is 2801 lines. About 330 of them run a script as a child process and use no instance state: `_scriptSpawn`, `argvEnvByteSize`, `spawnFailureText`, `spawnAndCapture`, `scriptCwd`, `executeScript`, `resolveScriptInterpreter` (around lines 71–115, 204–222, 2277–2492). Tests reach them through casts such as `runtime as unknown as { executeScript }` (`node-workflow-runtime.spawn-failure.test.ts`, `script-exec.test.ts`).

### Required behavior

- New module in `src/runtime/kernel/` with one public function, for example `runScriptProcess({ scriptsDir, scriptName, args, env, cwdFallback, io, stdin, onSpawn }): Promise<StepResult>`, plus the `StdinSource` / `StepIO` types it needs.
- It hides: shebang/interpreter resolution, the stdout tee and backpressure, single-settle, idle-kill, and the mapping of E2BIG / ENOENT spawn failures to step results.
- The runtime class calls it. Tests call the public function instead of casting to private members.
- The new file is under the 400-line and 8-import caps. Lower the lint maximum for `node-workflow-runtime.ts` if the caps are a ratchet by then.

### Acceptance

- `node-workflow-runtime.spawn-failure`, `script-exec` and `idle-kill` tests pass with no `as unknown as` cast to reach script execution.
- Journal lines, step artifacts and error texts are byte-identical: run a before/after differential of `run_summary.jsonl` (normalise timestamps, ids and hashes) and captured files over the e2e workflows that use scripts, and report the diff count (must be 0).
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.

## Extract output handles and the config-to-env table from the workflow runtime

Completed: 2026-11-27

Source: code audit 2026-11-15. No behaviour change.

### Current behavior

In `src/runtime/kernel/node-workflow-runtime.ts`:

- Output handles: lines around 294–380 and 2201–2269 plus the fields `handleRegistry`, `handleIdCounter`, `recoverMergeCounter`. Duplicates inside: `readFilePreview` (near 1998) and `readCapturePreview` (near 2787) are the same function; `handleStdinSource` (near 351) repeats lines near 1992; the bare-handle regex appears near 1645 and 1986.
- Metadata to env: `applyMetadataScope`, `scrubKernelKeys`, `resolveConfigAgentModel`, `resolveRecoverLimit` (around 2529–2637). `applyMetadataScope` is six near-identical LOCKED / IMPORT_UNLOCK blocks. `src/cli/run/env.ts` (lines 8–65) repeats the same config-key to env-key mapping. `env.ts` sets `JAIPH_AGENT_MODEL_LOCKED`, which nothing reads.

### Required behavior

- `class OutputHandles { create(ref, promise); createResolved(ref, result); is(value); resolve(id) }` plus pure helpers for forcing a value, deriving a stdin source, and merging failure captures, in their own module. One preview reader, one bare-handle pattern.
- One exported table `{ metaPath, envKey, entryOnly }[]` in the runtime package, used by `applyMetadataScope` and by `resolveRuntimeEnv` in `src/cli/run/env.ts` through the runtime's public entry.
- Remove the unread `JAIPH_AGENT_MODEL_LOCKED` write, or wire it up if the docs promise it (check `docs/env-vars.md`; keep docs and code in parity).
- New files are under the lint caps.

### Acceptance

- Unit tests for `OutputHandles` and for the table-driven `applyMetadataScope` covering each key in locked, unlocked, entry-module and imported-module cases; expected values taken from the current implementation.
- Existing runtime tests, `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
- `node-workflow-runtime.ts` counted lines drop; update its lint maximum.

## Use one failure-policy helper for exec steps in the workflow runtime

Completed: 2026-11-27

Source: code audit 2026-11-15. No behaviour change.

### Current behavior

In `src/runtime/kernel/node-workflow-runtime.ts`, the catch / recover / retry handling around a step is written three times: for a call step (around lines 1253–1320), for an inline script step (1321–1384), and for the async variant (1220–1247). Each copy is about 65 lines. `runNamedDef` (around 694–716) stops the heartbeat without `try/finally`, unlike `runRoot`.

### Required behavior

- One function, for example `runWithFailurePolicy(step, scope, runOnce: (stdin?) => Promise<StepResult>)`, used by all three sites.
- `runNamedDef` stops the heartbeat in `finally`.

### Acceptance

- Existing catch / recover / async tests pass unchanged.
- New test: `runNamedDef` on a def that throws leaves no heartbeat timer running.
- Before/after differential of journals over the e2e workflows that use `catch` and `recover` shows 0 diffs after normalisation.
- `npm test`, `npm run lint`, `bash e2e/test_all.sh` pass; lint maximum for the file lowered.

## Launch host runs through one module

Completed: 2026-11-27

Source: code audit 2026-11-15.

### Current behavior

Preparing and spawning a workflow leader (runtime env, `JAIPH_SOURCE_ABS`, run id, chain key, grant file, scripts dir, meta file, spawn, `writeChainKey`, cleanup) is written three times: `src/cli/commands/run.ts` lines 132–172, `run.ts` lines 275–303 (raw mode), and `src/cli/shared/workflow-call.ts` with `workflow-call-exec.ts`. The copies have drifted:

- raw mode uses `runtimeEnv[CHAIN_KEY_ENV] ?? generateChainKey()`; the other two always generate
- raw mode never sets `JAIPH_RUN_ID`

Leftovers from the bash runtime: `dummyBuiltPath = join(outDir, "entry.sh")` (`run.ts` near 294 and 382, `workflow-call-exec.ts` near 46) names a file that never exists and is used only for a `JAIPH_SCRIPTS` fallback in `node-workflow-runner.ts`; `JAIPH_META_FILE` is set in `workflow-launch.ts` and never read. The stderr line splitter is duplicated (`run.ts` 404–413, `workflow-call-exec.ts` 146–153; the latter caps output per completed line, so a stream with no newline grows without limit). `buf.stdout` in `run.ts` is never written, so the stdout branch of `drainBuffers` is dead. `src/cli/shared` imports from `run/*` and `telemetry/*`, so `serve` depends on `run` transitively.

### Required behavior

- One module (for example `src/cli/shared/host-run.ts`) with `launchHostRun({ inputAbs, workspaceRoot, outDir, scriptsDir, graphFile?, def, args, extraEnv, effectiveConfig, stdio, runId? })` returning `{ child, done: Promise<{ status, signal, runDir, summaryFile }>, cancel() }`. It owns env construction, chain key, grant file, meta file, timeout and cleanup.
- `jaiph run`, `jaiph run --raw`, serve and MCP all use it. Raw mode gets a run id and always generates a fresh chain key (state this in the CHANGELOG).
- Remove `entry.sh`, the `JAIPH_SCRIPTS` fallback and `JAIPH_META_FILE` if nothing reads them (keep `docs/env-vars.md` in parity). One stderr line splitter with a maximum line length.
- Move what the launcher needs out of `src/cli/run/` so `src/cli/shared` no longer imports from `src/cli/run`; add that as a dependency-cruiser rule.

### Acceptance

- Test: raw mode journal has a run id and verifies.
- Test: a 10 MB stderr line with no newline does not grow the splitter's buffer past the cap.
- `npm run arch:check` has a rule (with a synthetic-violation case in `src/arch-check.test.ts`) that `src/cli/shared` does not import `src/cli/run`.
- `integration/signal-lifecycle.test.ts`, `serve-server.test.ts`, `mcp-server.test.ts`, `run-summary-jsonl.test.ts`, workflow-launch tests, `npm test`, `npm run lint`, `bash e2e/test_all.sh` pass.
- `docs/architecture.md` describes the single launcher. CHANGELOG entry under Unreleased.

## Split progress rendering and result reporting out of the run command

Completed: 2026-11-27

Source: code audit 2026-11-15. No behaviour change in output.

### Current behavior

`src/cli/commands/run.ts` is exempt from the lint caps (480 counted lines, 24 import sources). Two clusters hold most of it:

- progress session: lines around 174–242 and 389–456 (`ttyCtx`, both intervals, `wireStreams`, `drainBuffers`, bottom-line clear/redraw)
- result report: lines around 458–543, `reportResult` with 11 positional parameters

`statSync(inputAbs)` near line 114 is unguarded: a missing file prints a raw `ENOENT … stat` message. `src/cli/commands/init.ts` line 52 has the same pattern, and `src/cli/commands/init.test.ts:92` is skipped with a note pointing to `.jaiph/tmp/qa_bug_report.md`, which is not in the repo. `src/cli/shared/paths.test.ts:19` silently skips when `.jaiph/tmp` does not exist.

### Required behavior

- `startProgressSession(child, emitter, { isTTY, colorEnabled, startedAt }): { stop() }` in `src/cli/run/`.
- `reportRunResult(outcome: RunOutcome): Promise<number>` in `src/cli/run/report.ts`, taking one object.
- `runWorkflow` reads as: parse args, load graph, preflight, launch, report. Remove `run.ts` from the lint cap exemptions if it now fits; otherwise lower its maxima.
- A missing or unreadable input path in `jaiph run` and `jaiph init` prints a one-line error naming the path and exits non-zero, with no stack or raw errno text.
- Unskip `init.test.ts:92`. `paths.test.ts` creates its sandbox directory instead of skipping.

### Acceptance

- `integration/tty-running-timer.test.ts` and all e2e golden trees pass unchanged.
- New tests: `jaiph run missing.jh` and the `init` case print the stated error.
- No `test.skip` / `{ skip: … }` remains in `init.test.ts` or `paths.test.ts`.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.

## Extract a run registry and a route table from the serve handler

Completed: 2026-11-27

Source: code audit 2026-11-15. No behaviour change.

### Current behavior

`src/cli/serve/handler.ts` is exempt from the lint caps (587 counted lines, 13 import sources).

- About 220 lines own the run state: `runs`, `orderCounter`, `idempotencyIndex` (around lines 63–72, 149–221, 312–318, 578–623, 767–803).
- Routing (lines 324–372) repeats "check method, check capability, decode id" eight times; the auth block is duplicated near 268–277.
- Argument validation (lines 413–420) repeats `src/cli/shared/mcp-server.ts` near line 237.

### Required behavior

- `class RunRegistry { start(spec, args, identity, hooks); get(id, principal); list(principal, page); cancel(id); findIdempotent(key, argsHash); inFlight(); cancelAll() }` in its own file. It hides the concurrency cap, the cancel-before-spawn race, eviction, idempotency reservation, persistence, and ownership filtering.
- Routing is a table `{ method, pattern, capability, handle }[]`, with auth and capability checks applied in one place.
- MCP-over-HTTP and the run-file endpoints (events, artifacts) are two route modules over the registry.
- One shared `validateToolArgs(spec, raw)` used by REST and MCP.
- Every file is under the lint caps; remove `handler.ts` from the exemptions.

### Acceptance

- Handler unit tests, `integration/serve-server.test.ts`, `serve-auth.test.ts`, `serve-restart.test.ts` and the OpenAPI validation test pass with no change to expected status codes or bodies.
- Unit tests for `RunRegistry`: concurrency cap, cancel before spawn, idempotent replay, cross-principal `get` returns nothing.
- A test that every route in the table declares a capability or is in an explicit list of open routes (`/healthz`, `/docs`, `/openapi.json`, assets).
- `npm test`, `npm run lint`, `npm run arch:check` pass.

## Carry diagnostics as a typed error instead of a formatted string

Completed: 2026-11-27

Source: code audit 2026-11-15. Output text stays byte-identical.

### Current behavior

`jaiphError` in `src/errors.ts` returns `new Error("file:line:col CODE msg")`. `diagnosticFromThrown` in `src/diagnostics.ts` (near line 48) recovers the fields with `/^(.+):(\d+):(\d+) (\S+) ([\s\S]+)$/`. `code` is typed `string`; there are about 30 distinct `E_*` codes and no central list. A message or path that contains text shaped like `:1:2 X ` can be mis-split.

### Required behavior

- `class JaiphError extends Error { file; line; col; code: DiagnosticCode }` with `message` exactly as today.
- `DiagnosticCode` is a string-literal union in `src/errors.ts` listing every code in use.
- `diagnosticFromThrown` uses `instanceof JaiphError` and no regex. A non-Jaiph error keeps today's fallback.
- `jaiph compile --json` output is unchanged.

### Acceptance

- `test-fixtures/compiler-txtar/parse-errors-snapshot.json` and the other compiler snapshots are unchanged.
- Test: a file path containing `:3:4 E_FAKE ` still yields the right file, line, column and code.
- A test that every `E_*` literal in `src/` (outside tests) is a member of `DiagnosticCode`.
- `npm test`, `npm run lint` pass.

## Remove bash-runtime leftovers and dead exports; stop shipping tests in dist

Completed: 2026-11-28

Source: code audit 2026-11-15.

### Current behavior

Stale code from the old bash runtime:

- `isInternalParamValue` matching `::impl`, `jaiph::execute_readonly`, `jaiph::prompt_impl` (`src/cli/shared/format-params.ts` lines 9–15) and `stepFunc: "jaiph::prompt"` (`src/cli/run/progress.ts` near line 109)
- deletions of `JAIPH_STDLIB`, `JAIPH_LIB`, `JAIPH_PRECEDING_FILES`, `BASH_ENV`, and a comment about an emitted `export JAIPH_SCRIPTS=…` (`src/cli/run/env.ts` lines 74–93)
- a stand-alone `main()` with `readStdin` in `src/runtime/kernel/prompt.ts` (lines 172–199) and a `require.main` block in `src/runtime/kernel/node-workflow-runner.ts` (lines 68–75); nothing invokes either
- `toImportSource` rewriting `.jh` to `.sh` (`src/transpile/resolve.ts` lines 19–20), used only by tests

Dead or misplaced:

- `JaiphTestModule` (`src/types.ts` near line 401) and `RuntimeModuleNode` (`src/runtime/kernel/graph.ts`): no importer
- `lookupDef`, `lookupScript`, `extractRunMeta` (`src/cli/shared/errors.ts`) and `formatParamsForDisplay`: used only by tests
- `HookEventName`, `HookConfig`, `HookPayload` live in layer-0 `src/types.ts` (lines 406–453) but are used only by `src/cli/run/hooks.ts` and `emitter.ts`
- `src/cli/commands/minisign-fixture.ts` is a test fixture in the production tree
- `src/config.ts` is outside every dependency-cruiser layer rule: it imports `./parser` and is imported by runtime and CLI, and has no row in `docs/agent-analyzability.md`

Build: the `build` script copies `src/runtime` into `dist/src/runtime`, a tree that is now all TypeScript. `dist/src/runtime/kernel` contains 58 `.ts` files, 32 of them tests, and `package.json` ships `dist/src/`.

### Required behavior

- Delete the stale code and the dead symbols above. Before deleting each env-var cleanup in `env.ts`, confirm nothing in `src/`, `runtime/`, `e2e/` or `docs/env-vars.md` still refers to it (there is a docs parity gate: `env.JAIPH_X` text under `src/` must match a `docs/env-vars.md` row).
- Symbols used only by tests: delete them with their tests if they pin nothing a user can observe; otherwise keep them and say why in the report.
- Move the hook types next to `src/cli/run/hooks.ts`. Move `minisign-fixture.ts` under `test-infra/` or a `*.test-fixture.ts` location excluded from the package.
- Add a dependency-cruiser rule and a docs row for `src/config.ts` (allowed imports: layer 0 and `src/parser.ts`), with a synthetic-violation case in `src/arch-check.test.ts`.
- The published package contains no `.ts` sources and no test files. Fix the build copy step or the `files` list.

### Acceptance

- `npm pack --dry-run` output (assert in a test or script under `scripts/`) lists no `*.test.js`, no `*.ts` except `*.d.ts`.
- `npm run arch:check` passes with the new `config.ts` rule; the synthetic violation fails.
- `tsc`, `npm test`, `npm run lint`, `scripts/build-registry.test.mjs`, the standalone-binary / release smoke tests in CI config, and `bash e2e/test_all.sh` pass.
- CHANGELOG entry under Unreleased.

## Accept a trailing # comment after any statement, and compile the doc samples

Completed: 2026-12-02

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

## Make parse errors for common agent mistakes say what to change

Completed: 2026-12-02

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

## jaiph serve: DELETE /runs/{id} removes a finished run and its files

Completed: 2026-12-02

Source: jaiph-factory sandboxing design, 2026-12-02. The factory copies each finished run (journal and artifacts) out of a long-lived `jaiph serve` worker through the API. The worker's runs then pile up on its disk, which in a container is memory-backed (`tmpfs`) and limited. Eviction (`JAIPH_SERVE_RETAIN_RUNS`, `JAIPH_SERVE_RETAIN_AGE_SEC` in `src/cli/serve/run-registry.ts`) drops runs from memory only; their directories stay on disk.

### Current behavior

- There is no way for a caller to tell the worker it is done with a run. A run's directory under `JAIPH_RUNS_DIR` stays until the worker's disk is wiped.

### Required behavior

- `DELETE /runs/{id}` on a terminal run (succeeded, failed, cancelled, interrupted) removes its registry record, its idempotency-index entry, and its run directory with everything in it, including artifacts and nested runs' directories under it. Answers `204`.
- On a run that is not terminal: `409 E_RUN_ACTIVE`, nothing removed. Unknown id: `404`.
- Needs the `cancel` capability, and under OIDC the principal must own the run, as for `POST /runs/{id}/cancel`.
- A later `GET /runs/{id}` is `404`. A `POST /{name}` that reuses the deleted run's idempotency key starts a new run.
- Removing the directory never follows a symlink out of the runs dir.
- The route appears in `GET /openapi.json`, the serve docs and the README's endpoint list.

### Acceptance

- Tests: delete a finished run, then `GET /runs/{id}` is `404` and its directory is gone; delete a running run is `409` and nothing changes; a symlink inside the run dir pointing outside is removed as a link, and its target is untouched; ownership is enforced under OIDC; the idempotency key is free after delete.
- `npm test` and `bash e2e/test_all.sh` pass. CHANGELOG entry under Unreleased.

## Typed records 1/9: one type grammar and one runtime checker with nesting, arrays and optional fields

Completed: 2026-12-05

Generalise the `returns` schema grammar into the type grammar that every later typed-records task builds on. The full design is `design/2026-12-05-typed-records.md` (sections "Type declarations", "Leaving the program", "One type grammar, one validator"). This task changes no syntax outside the `returns "…"` string.

### Current behavior

- `src/prompt-schema.ts` parses `{ field: type, … }` where a field type is a scalar (`string` / `number` / `boolean`), a string enum, or an array of records one level deep (`[{ a: string }]`). A record inside a record, `[[…]]`, an array of scalars, and optional fields are rejected.
- `src/runtime/kernel/schema.ts` `validateSchema` checks a parsed object against those fields and returns one error string. Unknown keys are accepted. `describeSchema` describes the shape to the agent.
- `node-workflow-runtime.ts` stores the agent's raw JSON source (`extracted.source`) in the capture variable.

### Required behavior

1. `src/prompt-schema.ts` exports a recursive type AST and a parser for this grammar (it stays a layer-0 leaf: no imports, no I/O):

   ```
   type_expr = scalar | enum | record | array | type_ref
   scalar    = "string" | "number" | "boolean"
   enum      = STRING { "|" STRING }
   record    = "{" [ field { sep field } [ sep ] ] "}"      sep = "," | newline
   field     = IDENT [ "?" ] ":" type_expr
   array     = "[" type_expr "]"
   type_ref  = TYPE_NAME | IDENT "." TYPE_NAME             TYPE_NAME starts uppercase
   ```

   The parser returns `type_ref` nodes unresolved; resolution is the caller's job. A `returns "…"` string must be a record at the top level and must not contain a `type_ref` (`E_PARSE`, `type names are not allowed inside a returns string; declare the type and write returns Name`). Keep the existing error codes and messages for inputs that were already rejected for the same reason; new rejections are `E_PARSE` with a message that says what to change.
2. `src/runtime/kernel/schema.ts` exports one checker: `checkValue(value: unknown, type): { ok: true; value: RecordValue } | { ok: false; message: string }`.
   - Nesting to any depth. Error messages use the existing path format extended to depth (`changes[2].owner.name`).
   - Optional field: key absent or `null` means absent. A required field that is absent or `null` is an error.
   - Unknown keys are dropped from the returned value (not an error).
   - The returned value is canonical: keys in declared order, absent optionals omitted.
3. `canonicalJson(value, type): string` produces compact JSON in canonical order. Use it wherever a typed prompt capture is stored as text (the capture variable and the `${capture}_${field}` exports).
4. `describeSchema` describes nested records, arrays of any element type, and optional fields in plain words, one line per top-level field, nested parts inline.
5. Existing `validateSchema` callers move to `checkValue`. Remove `validateSchema` if nothing else uses it.

### Acceptance

- `src/prompt-schema.test.ts`: nested record, array of scalars, array of arrays, array of records with nested records, optional fields, trailing separators, newline separators, and every rejected form (empty enum, trailing `|`, unterminated brackets, `type_ref` inside a returns string) with code and message.
- `src/runtime/kernel/schema.test.ts`: depth-3 path in an error message, `null` vs absent for optional and required fields, unknown keys dropped, canonical key order, and `canonicalJson` byte output for a fixed input.
- Existing tests for flat schemas, enums and one-level arrays pass unchanged (messages included), apart from the stored capture text, which is now canonical JSON. Update those expectations deliberately.
- An e2e case (extend `e2e/tests/24_prompt_schema_types.sh` and `e2e/prompt_schema_types.jh`) where a mocked prompt with `returns "{ meta: { owner: string, tags: [string] }, note?: string }"` binds, and `${r.meta}` prints canonical JSON.
- `docs/language.md` `prompt` table (Typed `returns` row) describes the new grammar. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 2/11: top-level `type` declarations and `returns TypeName`

Completed: 2026-12-05

Add named, reusable, exportable type declarations and let prompts reference them. The full design is `design/2026-12-05-typed-records.md` ("Type declarations", "Formatter"). This task depends on the shared type grammar in `src/prompt-schema.ts` (recursive type AST with nested records, `[T]`, optional `?` fields and unresolved `type_ref` nodes). If that grammar is not in the tree yet, stop and report it instead of re-implementing it.

### Required behavior

1. **Syntax.** `[export] type TypeName = type_expr` at top level. A record may span lines. Grammar in `docs/grammar.md` gets a `type_decl` production next to `def_decl`.
2. **Contextual keyword.** `type` is **not** added to the reserved-keyword list. It starts a declaration only at top level when followed by `TYPE_NAME =`. `const type = "x"`, `def f(type)`, and a def named `type` keep working (add tests).
3. **Names.** `TYPE_NAME` must start with an uppercase letter: `type review = …` is `E_PARSE` (`type names start with an uppercase letter: Review`). Type names share the unified per-module namespace (`type Review` plus `def Review` is `E_PARSE`, same message style as other clashes). `type` inside a def body is `E_PARSE` (`type declarations are top-level only`).
4. **Resolution** (validator): every `type_ref` resolves to a local type or to `alias.Name` of an imported module's **exported** type. Unknown name is `E_VALIDATE` listing the types in scope. Non-exported is `E_VALIDATE` (`"Review" is not exported from module "lib"`). A cycle (`type A = { b: B }`, `type B = { a: A }`) is `E_VALIDATE` (`recursive type "A": A -> B -> A`).
5. **`returns TypeName`.** `const r = prompt "…" returns Review`, `returns lib.Review`, and the named-prompt form `prompt name(p) = "…" returns Review` accept an unquoted type reference (or any unquoted `type_expr`) in addition to the existing string. At runtime the resolved type is used for the schema instruction and for validation, exactly as a string schema is. The AST stores either the raw string or a type reference. Keep compile-time field checks working for `r.field` on both forms.
6. **Formatter** (`src/format/`): emits `type` declarations in source order with the other declarations. A record that fits on one line within the existing width rule stays on one line; otherwise one field per line with trailing commas. `returns Review` is emitted unquoted. The formatter never adds or removes annotations.
7. **Graph / labels** (`src/graph/`): a `type` declaration is not a node. Make sure graph build ignores it without error.

### Acceptance

- Parser tests (`src/parse/`, new `parse-type-decl.test.ts`): single-line and multi-line records, `export type`, contextual-keyword cases from item 2, and every `E_PARSE` case with exact line and column.
- Validator tests: unknown type, non-exported import, cycle of length 1 and 2, name clash, `returns lib.Review` across modules (`test-fixtures/compiler-txtar/validate-errors-multi-module.txt`).
- `test-fixtures/compiler-txtar/valid.txt` gains a module using `type` and `returns Review`. Refresh snapshots with `UPDATE_SNAPSHOTS=1`.
- `integration/format-roundtrip.test.ts` covers short and long record types (format is idempotent).
- An e2e test (new `e2e/tests/NNN_type_decl_returns.sh` with `.jh` / `.test.jh`) where a mocked prompt `returns Review` with a nested field binds and a field prints.
- `docs/grammar.md` (production + validation catalog rows; mind the 380-body-line cap enforced by `integration/docs-grammar-language-split.test.ts`) and `docs/language.md` (new "Type declarations" section; `returns` accepts a type reference) are updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 3/11: record values with static types, deep field access and enum-literal checks

Completed: 2026-12-05

Make a typed prompt capture a real, statically typed record value instead of JSON text with a field list. The full design is `design/2026-12-05-typed-records.md` ("The record value type", "Runtime representation"). Applies to every typed capture: `prompt … returns "{…}"`, `returns TypeName` if type declarations exist, and the builtin `module` record.

### Current behavior

- The validator tracks "typed prompt captures" in `src/transpile/validate-step-ctx.ts` / `validate-def-scope.ts`: a set of names plus their flat schema fields. Only `IDENT.IDENT` field access parses (`src/parse/workflow-return-dotted.ts` and friends).
- At runtime the capture is a JSON string in `scope.vars`. `resolveSubjectValue` and `${var.field}` interpolation in `src/runtime/kernel/node-workflow-runtime.ts` `JSON.parse` it on every read.
- `const r2 = r` desugars to `"${r}"`, so `r2` is a plain string.

### Required behavior

1. **Static types in the validator.** Replace the typed-capture bookkeeping with one map from binding name to static type (`string` or a resolved type from `src/prompt-schema.ts`). Every existing typed-capture rule reads from it.
2. **Deep field access.** `r.a.b.c` parses and is checked segment by segment wherever `IDENT.IDENT` is accepted today: `${…}` in strings, bare in `return`, call arguments, `if` and `match` subjects, match arm bodies. An unknown segment is `E_VALIDATE` naming the type's fields at that level. Access through an array (`r.list.x`) is `E_VALIDATE` (`"list" is an array; index access is not supported`).
3. **Reading fields.** A scalar or enum field reads as text (`number` as JSON number text, `boolean` as `true` / `false`). A record or array field is a record value of that type and widens to canonical JSON in string contexts. An absent optional field reads `""`. Reaching through, binding, or passing an **optional** record / array field is `E_VALIDATE` (`"opt" is optional; read it as text or make it required`).
4. **Enum literal checks.** In `if s == "x"` / `!=` where `s` is an enum-typed field, the literal must be one of the enum's values. In `match` on an enum field, every string arm must be one of them. Violations are `E_VALIDATE` listing the allowed literals. Regex comparisons and regex arms are not checked.
5. **Whole-record subjects.** `if r == "…"`, `if r =~ /…/`, and `match r { … }` where `r` is a record or array are `E_VALIDATE` (`compare a field of "r", not the whole record`).
6. **`const r2 = r`** keeps the record type when `r` is a record (also `const f = r.meta` for a required record field). String sources keep today's behaviour.
7. **Runtime.** `Scope` gains `records: Map<string, RecordValue>`. A name lives in exactly one of `vars`, `handles`, `records`. Typed captures bind there (the `${capture}_${field}` string exports stay, derived at bind time). Field reads walk the stored value; no `JSON.parse` on read. `${r}` and every place a string is expected (script args, `stdin`, `send` payload, untyped `return`, string params) use `canonicalJson` from `src/runtime/kernel/schema.ts` (add a minimal one if it does not exist yet: compact JSON, keys in declared order).

### Acceptance

- Validator tests for items 2–6, each with the exact message: unknown segment at depth 1 and 3, through-array access, optional record field reach-through, bad enum literal in `if` and in `match`, regex on enum field allowed, whole-record `if` / `match`, `const r2 = r` keeps field access legal.
- Runtime tests (`src/runtime/kernel/node-workflow-runtime.*.test.ts`): deep field read, `${r}` canonical bytes, record passed as a script argument arrives as canonical JSON, `const r2 = r` then `r2.a.b`, and a test that fails if field reads re-parse JSON (for example: a spy on `JSON.parse`, or a record whose stored source text differs from its canonical form).
- `module.dir` and friends behave exactly as before (existing tests green).
- `e2e/dot_notation.jh` / `.test.jh` extended with a nested field and an enum `if`.
- `docs/language.md` Value types table gains a `record` row; the `if` / `match` subject rows and the Dot-notation row describe deep access and enum checks. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 4/11: script result types `script name = … returns T`

Completed: 2026-12-05

Let a script declare the record type its stdout must parse into, the same way a prompt does with `returns`. Scripts and prompts are the only places text becomes a record; there is no conversion operator (no `as`). The full design is `design/2026-12-05-typed-records.md` ("Script results"). Requires the recursive type grammar plus `checkValue` / canonical JSON in `src/runtime/kernel/schema.ts`, and record values in scope (`Scope.records` plus static types in the validator). If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** An optional `returns type_expr` on every named script form:
   - `script load = 'cat config.json' returns Config` (single-line body: on the same line).
   - Multi-line bodies (`'''…'''` and fenced): `returns Config` on the line after the closing delimiter, exactly as named prompts place it after `"""`.
   - `script x use TOKEN = … returns T` (the `use` clause stays before `=`).
   - `import script "./load.py" as load returns Config` and `… as load use TOKEN returns Config` (`returns` after the optional `use` clause).
   - Nested script declarations inside a def accept it too.
   `type_expr` is a type name, `alias.Name`, or an inline type (`returns { ok: boolean }`); the string form `returns "{…}"` is accepted as on prompts.
   `ScriptDef` (and the script-import AST) gains `returns?`. Grammar productions in `docs/grammar.md` (`script_decl`, `import_script_stmt`) gain `[ returns_type ]`.
2. **Inline scripts** cannot declare a result type: `'…'(args) returns T` is `E_PARSE` (`name the script to declare its result type: script x = '…' returns T`).
3. **Runtime.** When the script exits 0, its trimmed stdout must be exactly one JSON value matching `T` — no fenced-block or prose extraction (that stays specific to prompts, because agents wrap JSON in prose and scripts should not). Invalid JSON fails the step with `script "load" returns Config: not valid JSON: <parser message>`; a shape mismatch with `script "load" returns Config: <message from checkValue>` (nested path). Not retried. A non-zero exit fails exactly as today, without parsing. Stderr is unaffected.
4. **Callers.** `const c = load()`, `alias.load()`, and `return load()` yield a record of type `T` (validator static type and `Scope.records`); field access is checked statically. `async load()` is `Handle<T>`; every existing force site resolves it to the record. In string positions the record widens to canonical JSON. `catch` / `recover` handle a parse failure like any failed step, and the binding carries the message.
5. **Pipelines.** A typed script's result is a record, not a byte stream: using it as a `stdin` producer or a non-final pipeline stage is `E_VALIDATE` (`script "load" returns Config; it cannot feed a pipeline`). As the final stage (`stdin x -> load()`) it is allowed and yields the record.
6. **No implicit text conversion.** A string never becomes a record anywhere else in the language. Keep that true: there is no `as`, and record-typed positions reject string-typed values (later tasks add those positions with a hint pointing at `returns`).
7. **Formatter** emits `returns T` as described in item 1 and lays out long inline record types like type declarations.

### Acceptance

- Parser tests for every form in item 1 (with exact placement rules and errors for a misplaced `returns`), and item 2, with line and column.
- Validator tests: field access on a typed script result; unknown field rejected; pipeline producer / middle stage rejected and final stage accepted; cross-module `import script … returns lib.Config`.
- Runtime tests: valid JSON binds and extra keys are dropped; trailing prose after the JSON fails (no extraction); invalid-JSON and nested-mismatch messages; non-zero exit fails without a parse message; `catch` receives the message; `recover` retries and succeeds on the second attempt; `async` + resolve yields the record.
- An e2e test (new `e2e/tests/NNN_script_returns.sh` with `.jh` / `.test.jh`) where a script prints JSON, a nested field is logged, and a failing case asserts the exit code and message.
- Round-trip formatter test (`integration/format-roundtrip.test.ts`). `docs/language.md` (scripts section and Value types) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 5/11: record literals, annotated consts, and one assignability check

Completed: 2026-12-05

Let programs build records directly: `const r = { status: "approve", changes: [] }`, with fields that may hold calls and prompts. A string never becomes a record; literals are how records are made inside a program. The full design is `design/2026-12-05-typed-records.md` ("Record literals", "Assignability"). Requires the recursive type grammar in `src/prompt-schema.ts`, record values with static types in the validator and `Scope.records` at runtime, and canonical JSON. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** Record literal `{ field: value, … }` and array literal `[ value, … ]`, multi-line allowed, fields separated by `,` or newlines, trailing separator allowed. New `Expr` kinds (for example `record_lit` / `array_lit`) in `src/types.ts`. `{` at the start of a const / return value is a literal; make sure this does not collide with any existing `{` use (blocks, `${`, triple-quoted bodies) and add tests for the boundaries.
2. **Positions.**
   - `const` right-hand side and `return` value: any literal.
   - Call argument, `send` payload: **data literals only** (no calls or prompts anywhere inside). A producing field there is `E_PARSE` (`bind the call to a const first; calls cannot be nested inside call arguments`).
   - Not allowed in `${…}`, `if`, or `match` subjects (`E_PARSE`).
3. **Field values.**
   - Data: string literal (with `${…}`), number literal, `true` / `false`, bare identifier, dotted field reference (`r.a.b`), nested record or array literal.
   - Producing (only in `const` / `return` literals): a def or script call, an inline script, an inline or named prompt with or without `returns`, a `match` expression. `async` in a field is `E_PARSE`. A `prompt … returns T` in a field satisfies the capture rule.
4. **Annotated const.** `const r: type_expr = value`. Purely a compile-time check: the value must be assignable to the type, and the binding gets that type. Works with any value, not only literals (for example `const r: Review = review_diff(d)`). A string-typed value for a record type is `E_VALIDATE` (`"r" is Review, got string; text becomes a record only through a prompt or script that declares returns Review`).
5. **Types of literals.** Without an expected type a literal gets its own anonymous type, and plain string literals keep string-literal types (`"approve"`), so they can later fill enum fields. `"${x}"` is `string`. A producing field has the type of what it produces (record for typed defs / scripts / prompts, else `string`). With an expected type (annotated const now; typed def returns, typed params and typed channels when they exist), the literal is checked against it: required fields present, no extra fields, values assignable. Errors name the field path (`changes[1].note: expected string, got number`).
6. **One assignability check.** Add a single compiler module (for example `src/transpile/type-assign.ts`) implementing the table in the design doc's "Assignability" section: scalars, string-literal types into `string` / enums, enum subset into enum or `string`, exact-field records with optional fields, arrays, and `[]` into any array type. Every typed position uses it; later tasks (def return types, typed params, typed channels) are required to call it, so give it a small, documented API and full unit tests.
7. **Runtime.** Build the value field by field, in source order, nested literals depth-first. Producing fields force output handles (a field is a force site; a record never holds a handle). If a field fails, later fields do not run and the step fails with the field path prefixed to the error (`responses.agent2: prompt returned invalid JSON`). The finished value is stored in canonical form in `Scope.records`; data fields are not validated again at runtime.
8. **`catch` / `recover`** on a step whose value is a literal are `E_PARSE` (`bind the call to its own const to handle its failure`).
9. **Formatter** lays out literals like record types: one line if it fits the existing width rule, otherwise one field per line with trailing commas; `const r: T = …` with single spaces. Round-trip must be idempotent.

### Acceptance

- Parser tests: every position in item 2 (accepted and rejected, with line and column), every field-value form in item 3, multi-line and trailing separators, `{` boundary cases from item 1, `catch` / `recover` rejection.
- `type-assign` unit tests covering every row of the assignability table, including negatives.
- Validator tests: annotated const success and failure; unannotated literal later passed into an enum position via `const r2: Review = r`; `"${x}"` into an enum field rejected; extra and missing fields; nested path in messages; untyped call into a record field position rejected under an annotation.
- Runtime tests: data literal canonical bytes; the `responses` example from the design doc with mocked prompt and def (both fields bound, nested field read); field failure stops later fields (assert a later script did not run) and carries the path; output handle forced in a field.
- An e2e test (new `e2e/tests/NNN_record_literals.sh` with `.jh` / `.test.jh`) building a literal with a prompt field and a script field, then passing it to a script as canonical JSON.
- `integration/format-roundtrip.test.ts` covers short and long literals.
- `docs/language.md` (`const`, `return`, Value types, a "Record literals" section) and `docs/grammar.md` (productions and validation catalog; mind the 380-body-line cap in `integration/docs-grammar-language-split.test.ts`) updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 6/11: def return types `def name(params): T`

Completed: 2026-12-05

Let a def declare the record type it returns, checked at compile time, so callers get typed values. The full design is `design/2026-12-05-typed-records.md` ("`def name(params): T`"). Requires record values with static types in the validator and `Scope.records` at runtime, typed results from `prompt … returns T` and `script … returns T`, and record literals with the shared assignability module. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `def name(params): type_expr {` (also with `export`, and for nested defs). The `def_decl` production in `docs/grammar.md` gains `[ ":" type_expr ]` between `)` and `{`. `Def` in `src/types.ts` gains `returnType?`.
2. **Return checks.** In a def with a return type, every `return` — including a `return` inside `catch` / `recover` bodies that returns from the def — must be assignable to that type (design doc "Assignability"; call the shared assignability module added with record literals, for example `src/transpile/type-assign.ts`). A record literal in a `return` is checked against `T` contextually. A string-typed return is `E_VALIDATE` (`def "x" returns Review, got string; text becomes a record only through a prompt or script that declares returns Review`). A record of a different shape is `E_VALIDATE` naming the first differing field. A bare `return` with no value is `E_VALIDATE`.
3. **Definite return.** A step list definitely returns if it contains a top-level `return` or `fail`, or an `if` with an `else` where every branch definitely returns. A typed def that can finish without returning is `E_VALIDATE` (`def "x" declares : Review but can finish without returning one`) at the def's line.
4. **Callers.** `const r = typed()` and `alias.typed()` bind a record of type `T` (validator static type and `Scope.records`). `async typed()` is `Handle<T>`; resolving it (every existing force site) yields the record. Passing `typed()`'s result into string positions widens to canonical JSON.
5. **Runtime.** `StepResult` gains `returnRecord`. A typed def sets it, `executeSteps` / call sites propagate it like `returnValue`, and `recover` / `catch` return propagation carries it. An entry def's typed return is written to the return file as canonical JSON.
6. **Untyped defs** are unchanged.
7. **Formatter** emits `def name(a, b): Review {`.

### Acceptance

- Parser tests for the header form (with and without params, `export`, nested, imported-type reference) and malformed forms (`def f():`, `def f() Review {`) with line and column.
- Validator tests: string return (with the hint), wrong-shape return, return inside `catch`, missing return on one `if` branch, `fail` as a terminating step, cross-module typed call with field access.
- Runtime tests: record propagates through `return`, through `async` + resolve, through `catch` return, and to the entry return file as canonical JSON.
- An e2e test (new `e2e/tests/NNN_typed_def_return.sh`) chaining prompt `returns` → typed def → caller field access → script argument.
- Round-trip formatter test. `docs/language.md` (def section and `return` rules) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 7/11: typed def parameters, checked at call sites and at entry

Completed: 2026-12-05

Let def parameters declare record types. Calls are checked at compile time; text arriving from outside (CLI, `serve`, MCP) is parsed at entry. The full design is `design/2026-12-05-typed-records.md` ("Typed parameters"). Requires record values with static types, record literals with the shared assignability module, and `checkValue` in `src/runtime/kernel/schema.ts`. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `def apply(r: Review, note) { … }`. An unannotated parameter is `string`. `Def.params` keeps names and gains a parallel type list (or becomes `{ name, type? }[]`; update all users). Named prompts' params stay untyped (a typed prompt param is `E_PARSE`, `prompt parameters are text`).
2. **Call sites.** For each argument bound to a typed parameter the argument must be assignable to the parameter type (design doc "Assignability"; call the shared assignability module added with record literals). A data record literal argument is checked against the parameter type contextually. A string argument is `E_VALIDATE` (`argument "r" of "apply" is Review, got string; text becomes a record only through a prompt or script that declares returns Review`). A record argument to an untyped parameter widens to canonical JSON (allowed). Applies to direct calls, `alias.` calls, `async` calls, and channel route targets once channels are typed.
3. **Inside the def** the parameter is a record binding with static type `T` (field access checked).
4. **Entry defs.** When a typed-parameter def is the run target (`jaiph run file.jh args…`, `serve` HTTP runs, `jaiph mcp` tool calls), the runtime parses each typed argument with the strict script-result rule (trimmed text must be exactly one JSON value matching `T`, checked with `checkValue`) before the first step. A failure exits non-zero with `argument "r": <message>` and runs no step (no step events beyond the run start / failure). This is the one place outside prompts and scripts where text becomes a record, because the text comes from outside the program.
5. **Formatter** emits `def apply(r: Review, note)`.

### Acceptance

- Parser and validator tests for every case in items 1–3, with messages.
- Runtime tests: record param field access; widening to an untyped param; entry parse success and failure through `runNamedDef` (or the equivalent entry function).
- CLI e2e: `jaiph run file.jh '{"status":"approve","changes":[]}'` succeeds and `jaiph run file.jh 'nope'` fails with the message and a non-zero exit.
- An MCP or serve integration test (`integration/mcp-server.test.ts` or `integration/serve-server.test.ts`) asserting that a malformed typed argument fails the call with the message.
- Round-trip formatter test. `docs/language.md` and `docs/grammar.md` updated; `docs/cli.md` / `docs/mcp.md` / `docs/serve.md` mention that typed params take JSON text. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 8/11: validate test mocks against declared types

Completed: 2026-12-05

A mock must not drift from the real shape. The full design is `design/2026-12-05-typed-records.md` ("Tests and mocks"). Requires typed prompt captures as records and `checkValue` in `src/runtime/kernel/schema.ts`; typed script results and typed def returns if they exist in the tree.

### Required behavior

1. A `mock prompt` response (queued string, queued const, or `mock prompt { … }` arm) consumed by a prompt with `returns T` is checked against `T` when it is consumed, using the same extraction and `checkValue` path as a live reply, and fails the test with the same message plus the mock's source line (`mock prompt at line N: …`).
2. A mocked script whose real declaration has `returns T`, and a mocked def whose real declaration has `: T`, must produce a value matching `T` (scripts with the strict script-result rule: trimmed output is exactly one JSON value); same failure format, naming the mocked target and the mock's line. Implement in `src/runtime/kernel/mock.ts`, `runtime-mock.ts`, `node-test-runner.ts` as appropriate.
3. Out of scope: compile-time checking of mock strings. Which prompt consumes which queued mock is only known at runtime, so all checks happen at consumption.

### Acceptance

- `node-test-runner` tests: valid typed mock passes; mock missing a required field fails with the field path and mock line; pattern-arm mock validated; untyped prompt mock unchanged.
- A mocked typed script and a mocked typed def each fail on a wrong shape and pass on the right one.
- `e2e/prompt_schema_types.test.jh` gains a negative test asserting the failure (use the existing expected-failure pattern in the test DSL, or an e2e shell test asserting the exit code and message).
- `docs/testing.md` documents the rule. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 9/11: typed channels `channel name: T -> routes`

Completed: 2026-12-05

Give channel payloads a type so `send` is checked at compile time and route targets receive records. The full design is `design/2026-12-05-typed-records.md` ("Where types are written"). Requires record values with static types, the shared assignability module, and typed def parameters. If those are not in the tree, stop and report it.

### Required behavior

1. **Syntax.** `channel findings: Finding -> analyst, reviewer` (routes optional as today: `channel findings: Finding`). `ChannelDef` gains `payloadType?`.
2. **Send.** `send x -> findings` requires `x` to be assignable to the channel's type (shared assignability module added with record literals); a data record literal payload is checked against it contextually. A string payload is `E_VALIDATE` (`channel "findings" carries Finding, got string; text becomes a record only through a prompt or script that declares returns Finding`). Untyped channels are unchanged and accept a record by widening to canonical JSON.
3. **Routes.** Each route target's first parameter must accept the payload type (typed with the same type, or untyped, which receives canonical JSON). A typed first parameter of a different type is `E_VALIDATE`.
4. **Runtime.** The queued message keeps the record value; delivery binds it to the route target's typed parameter without re-parsing. The `inbox/NNN-<channel>.txt` audit copy stores canonical JSON.
5. **Formatter** emits `channel findings: Finding -> analyst, reviewer`.

### Acceptance

- Parser, validator and formatter round-trip tests for items 1–3 and 5.
- Runtime test: typed send delivered to a typed route target with field access; audit file content is canonical JSON.
- An e2e test (new `e2e/tests/NNN_typed_channel.sh`).
- `docs/inbox.md`, `docs/language.md` (`send`), and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 10/11: `for` over arrays

Completed: 2026-12-06

Let `for` iterate array values element by element, with each element statically typed. The full design is `design/2026-12-05-typed-records.md` ("The record value type", rows `for` over an array and Indexing and length). Requires record values with static types (`Scope.records`), array types `[T]`, and record / array literals. If those are not in the tree, stop and report it.

### Current behavior

`for <iter> in <source> { … }` (`for_lines` step, `docs/language.md`) iterates the lines of a string variable. An unresolved async handle as the source is read as its opaque token (documented caveat in `docs/spec-async-handles.md`).

### Required behavior

1. **Array sources.** When the source is statically an array (`[T]`) — a record field (`r.changes`), a const bound to an array literal or a typed result, or a typed parameter — the loop binds each element in order. The source may be a bare identifier or a dotted field reference (deep access allowed).
2. **Element binding.** The loop variable has the element's static type: a record element is a record binding (field access checked statically inside the body); a scalar or enum element reads as its text, and an enum element keeps its enum type for `if` / `match` literal checks. Array-of-array elements are array bindings that can be iterated by a nested `for`.
3. **Edges.** An empty array runs zero iterations. `for` over a record (not an array) is `E_VALIDATE` (`"r" is a record; iterate one of its array fields`). `for` over an optional array field is `E_VALIDATE` (`"opt" is optional; make it required to iterate it`). A string source keeps today's line iteration exactly.
4. **Handles.** If the source is `Handle<[T]>` (async typed def or script), the loop resolves it first and iterates the array. Do not reproduce the string-handle caveat for typed handles.
5. **Indexing stays out.** `r.list[0]` is `E_PARSE` (`indexing is not supported; iterate with for`).
6. **Runtime.** Iterate the stored value in `Scope.records`; no JSON parsing. The loop variable is bound in the per-iteration scope the existing `for` uses (`records` for record / array elements, `vars` for scalar text).

### Acceptance

- Validator tests: array field, array literal const, typed param and typed def result as sources; field access on a record element checked (unknown field rejected); enum element literal check in `if`; record source and optional array rejected; indexing rejected with line and column.
- Runtime tests: order preserved; empty array; nested `for` over `[[string]]`; typed async handle source resolved; string source line iteration unchanged (existing tests green).
- An e2e test (new `e2e/tests/NNN_for_arrays.sh` with `.jh` / `.test.jh`) iterating `r.changes` from a mocked prompt and logging a field per element.
- `docs/language.md` (`for` section and the step table row) and `docs/grammar.md` updated. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, and `bash e2e/test_all.sh` pass.

## Typed records 11/11: document typed records for users and agents

Completed: 2026-12-06

### PO notes

### PO notes

Done by hand in the main session after the engineer loop (10 runs) ended at task 10.

- New explanation page `docs/spec-typed-records.md`, linked once in the Explanation nav after Async Handles. Both samples compile.
- `docs/jaiph-skill.md`: the skill body is capped at 120 lines, so the typed-records guidance is one paragraph, not an example; the full example lives on the spec page. Fixed two outdated mistakes (parameters "bare names only, no type"; `returns` "must be quoted"). `src/runtime/embedded-assets.ts` regenerated.
- `docs/why-jaiph.md` mentions named types.
- `design/2026-12-05-typed-records.md` marked shipped, example fixed (named prompts need `prompt name(…)`; no nested calls in arguments), and an "Implementation notes" section lists the review gaps. Those gaps are queued as follow-up tasks.
- CHANGELOG: one Docs entry. The Unreleased Summary has 10 bullets (one per feature task); consolidate to 3–5 at release.

Publish user-facing documentation for typed records once the feature tasks have landed. The design is `design/2026-12-05-typed-records.md`; the reference pages (`docs/language.md`, `docs/grammar.md`) were updated by each feature task. Only document behaviour that is in the tree: check each feature (`type`, `prompt … returns T`, `script … returns T`, deep field access, record literals (including call and prompt fields), `const r: T`, `def …: T`, typed params, mock validation, typed channels, `for` over arrays) with a compiling sample before describing it, and leave out anything not implemented.

### Required behavior

1. New explanation page `docs/spec-typed-records.md` (front matter like `docs/spec-async-handles.md`: `title`, `permalink: /spec-typed-records`, `diataxis: explanation`, `redirect_from`). Content: the two-zone model (static inside, checked where text enters: prompts, scripts, entry arguments), why `returns` lives on declarations and there is no conversion operator, canonical JSON when values leave the program, what is deliberately missing (`as` / text-to-record conversion, mutation, `async` literal fields) and why. Summary-first and within the size rules in `integration/docs-structure.test.ts`. Link reference sections instead of restating rules (ADR `design/0003-docs-one-fact-one-owner.md`).
2. Add it to the Explanation section of the nav in `docs/_layouts/docs.html` (exactly once; `integration/docs-nav-structure-task7.test.ts`).
3. `docs/jaiph-skill.md`: a short section with one end-to-end example and the rules an agent writing Jaiph needs (`type`, `prompt/script … returns T`, record literals, `const r: T`, `def …: T`, typed params). Run `npm run build` so `src/runtime/embedded-assets.ts` is regenerated, and commit the regenerated file.
4. `docs/why-jaiph.md` "Strict structure around AI steps" mentions named types and typed script results in one or two sentences.
5. Every code sample compiles (`integration/docs-sample-compile.test.ts`).
6. Set the design doc's **Status** to `shipped` and list anything that changed during implementation.

### Acceptance

- `integration/docs-*.test.ts`, `npm test`, and `npm run lint` pass.
- `src/runtime/embedded-assets.ts` matches `docs/jaiph-skill.md` after `npm run build` (no diff).
- CHANGELOG entry under Unreleased.

## Typed records follow-up: reject indexing inside string interpolation

Completed: 2026-12-06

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

## Typed records follow-up: put the type error in the catch / recover binding

Completed: 2026-12-06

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

## Typed records follow-up: fix three misleading diagnostics

Completed: 2026-12-06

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

## Breaking: strict `${…}` interpolation, and `\$` as the escape for a literal `$`

Completed: 2026-12-06

In an orchestration string, any `${…}` that is not a valid reference is printed as written: `log "a${ r.n }b"` prints `a${ r.n }b`, and the same goes for `${r.n-x}`, `${}`, `${r.}`, and `${r.list [0]}`. That is silent wrong output. There is also no way to write a literal `$` before `{`, `(`, a digit, or a name: `"cost $5"` is `E_PARSE log cannot use bare interpolation`. And `\${r.n}` prints `\x`, because `\"` is the only escape today. New rule: **every `${` must start a valid interpolation, otherwise it is a compile error. `\$` writes a literal `$`.**

### Rules

1. **Strings covered:** every orchestration string that is interpolated, `"…"` and `"""…"""` alike. That includes `log` / `logerr` / `logwarn` / `fail` messages, anonymous and named prompt bodies, `return` and `const` strings, call arguments, `send` payloads, match-arm result strings, and any other interpolated string the parser accepts. Find them all through `validateJaiphStringContent`, `validate-expr.ts`, `call-args.ts`, and `match-arms.ts`. Script bodies are **not** covered: bash `${var:-x}` and `${arr[0]}` stay bash. List the covered positions in `docs/grammar.md`.
2. **Valid interpolations:**
   - `${name}`
   - `${name.field…}`
   - the existing inline managed call `${ref(args)}`
   - whatever forms later tasks add (the optional-values task adds `${x ?? default}`)

   No whitespace is allowed inside the braces.
3. **Anything else after `${`** is `E_PARSE invalid interpolation "${…}"; write \${ for a literal ${`, reported at the `${` column. That covers spaces, operators, an empty `${}`, a trailing dot, a missing `}`, and a space before `[`. Indexing keeps its own message (`indexing is not supported; iterate with for`).
4. **Escape:** `\$` produces a literal `$` and is consumed, so `"\${HOME}"` gives the text `${HOME}`, `"cost \$5"` gives `cost $5`, and `"\$(date)"` gives `$(date)`. The bare-interpolation, command-substitution, and shell-fallback checks don't fire on an escaped `$`. All other backslashes keep today's rule: they stay as written, and `\"` remains an escape. Update the existing messages to suggest the escape. For example, `log cannot use bare interpolation; use ${n} instead of $n, or \$ for a literal $`.
5. **Runtime:** `interpolate` decodes `\$` to `$` after resolving references, so an escaped `${` is never resolved. As a defensive check, an unresolved `${` that reaches the runtime is an error, never literal output.
6. **Formatter:** keeps `\$` exactly as written and round-trips.
7. **Indexing error column (moved here from the diagnostics task):** the indexing check from commit d95bfefa reports the statement column for `log "v=${r.list[0]}"`, `const v = "${r.list[0]}"`, and `send "${r.list[0]}" -> ch` (column 1). Report the `${` column in every string position, as call arguments already do.

### Migration in the same commit

Fix every string that now fails, in `.jaiph/*.jh`, `e2e/`, `examples/` (if present), `docs/` code blocks, `src/**/*.test.ts` jh snippets, `test-fixtures/`, and `plugins/*/test/fixtures/`. Prompt bodies that show shell snippets are the likely cases. `jaiph compile .jaiph` and `jaiph test .jaiph` must pass, because the engineer loop runs from `.jaiph/`.

### Acceptance

- Parser tests with the exact line and column for each invalid form in rule 3, in at least `log`, a `"""` prompt body, a const string, a call argument, `send`, and a match-arm string, plus the indexing column cases in rule 7. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests: `\${HOME}`, `\$5`, `\$(date)`, a `\$` next to a real `${n}` in the same string, `\$` inside a `"""` prompt body (the agent sees `${HOME}`), and a bash script body with `${arr[0]}` and `${v:-d}` still compiling and running.
- Formatter round-trip test for `\$`.
- Docs: in the `docs/grammar.md` lexical rules, the escapes are now `\"` and `\$`; add the covered positions (rule 1) and validation catalog rows. Also update the `docs/language.md` string and interpolation section, and `docs/jaiph-skill.md`'s `$name` mistake bullet ("…or `\$` for a literal `$`"); then run `npm run build` to regenerate `src/runtime/embedded-assets.ts`. CHANGELOG under Unreleased, marked **Breaking**, with before/after examples.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: harden JSON ingress (prototype keys, numbers, NUL, extraction cost)

Completed: 2026-12-06

Text becomes a record in four places: `prompt … returns T` (`extractJson` + `checkValue`), `script … returns T` and typed entry / def arguments (`parseScriptResult` / `checkEntryArg`), and typed `mock def` values (`runtime-mock.ts`). All live in `src/runtime/kernel/schema.ts`. Parsing is native `JSON.parse`, so escapes, `\uXXXX`, deep nesting (1e6 levels: 95 ms, no stack issue) and 50 MB strings are handled correctly. Unknown keys are already dropped at every level, and the stored value is the canonical copy, not the raw text. The audit found five defects in what happens around the parse. Each was reproduced against `dist/`.

### Current behavior

1. **Inherited keys are treated as present.** `checkAt`, `canonicalize`, and `walkRecord` test fields with `name in obj`, which follows the prototype chain. `type T = { a: string, toString?: string }` compiles. A script printing `{"a":"x"}` then fails with `script "load" returns T: toString expected string, got function`, although the field is optional and absent. A required `constructor` gives the same wrong message instead of `missing required field`. Through `walkRecord`, an absent optional `toString` would read as the function's source text.
2. **A `__proto__` field silently vanishes.** `type T = { __proto__: { x: string } }` is accepted. The checked value comes out as `{}`, and `out.__proto__ = …` swaps that object's prototype. This only affects the local object, not `Object.prototype`, but the data is lost without an error.
3. **Overflowing numbers become `null`.** `{"n":1e400}` parses to `Infinity`, passes `typeof === "number"`, and canonical JSON emits `{"n":null}` for a required `number`. The spec says canonical JSON never contains `null`. `9007199254740993` silently becomes `9007199254740992`, which corrupts large IDs. `-0` becomes `0`, which is fine.
4. **NUL bytes fail late, with an internal message.** `{"a":"x\u0000y"}` is accepted. Passing `r.a` to a script then fails with Node's `The argument 'args[1]' must be a string without null bytes`. Lone surrogates (`"\ud800"`) are accepted and turn into U+FFFD when written as UTF-8, a silent change.
5. **`extractJson` is quadratic in line length.** For each `{` on a line, `balancedObjectEnd` scans to the end of the line. Timings on a line of N `{`: 8,000 takes 107 ms and 32,000 takes 1.7 s, so 1 MB would take about 30 minutes. A prompt-injected agent reply can hang the run.

### Required behavior

1. Use `Object.hasOwn` (or an equivalent own-property check) for every field lookup in `schema.ts`, `build-literal.ts`, and `runtime-mock.ts`. A grep for `" in "` on record values in `src/runtime/kernel/` and `src/type-world.ts` should find none left.
2. The compiler rejects the field names `__proto__`, `constructor`, and `prototype` in `type` declarations, inline types, `returns "{ … }"` strings, and record literals, with `E_VALIDATE field name "<name>" is reserved`. Even so, JSON input carrying those keys must not change any object's prototype (build checked records with `Object.defineProperty`, or with `Object.create(null)` objects converted at the end; pick one and test it).
3. A `number` field accepts only finite values: `Number.isFinite`, else `<where> expected a finite number`. An integer outside ±(2^53−1) is rejected with `<where> number <text> is outside the safe integer range; declare the field as string`. Detect that by checking `Number.isInteger(v) && !Number.isSafeInteger(v)`.
4. A `string` value or enum value containing U+0000 is rejected with `<where> contains a NUL character`. A value that is not well-formed UTF-16 (`!v.isWellFormed()`) is rejected with `<where> contains an unpaired surrogate`. Object keys are not checked, because unknown keys are dropped anyway.
5. `extractJson` runs in linear time per line, or caps its work. A 1 MB line of `{` and a 1 MB line of `{"a":` must finish in under 1 s, and the existing extraction tests must still pass. Acceptable approaches: one string-aware pass that records matching close positions, or a cap on the starting `{` positions tried per line (for example, the last 64), documented in a comment.
6. Every check above applies on all four ingress paths, through the shared `checkAt`. Prompt messages keep the `prompt response field "…"` wording, and script, entry, and mock messages keep the bare-path wording.

### Null (pin current behavior, no change)

The type language has no null type. In JSON input, a `null` record field means absent: allowed for `name?:`, and `missing required field` for a required field. A `null` array element or root is a type error (`expected string, got null`). Canonical JSON never emits `null`, because absent optionals are omitted. Add tests that pin each of these on the script path and the prompt path.

### Acceptance

- Unit tests in `src/runtime/kernel/schema.test.ts` (or a new `schema-hardening.test.ts`) for every item in Current behavior, each failing before the fix.
- A runtime test that a typed script with an absent optional `toString`-like field, but under an allowed name, still binds correctly. Also compile-error tests for the reserved names, with line and column, added to `test-fixtures/compiler-txtar/` and the snapshot refreshed.
- An e2e or runtime test: a typed script that prints `{"a":"x\u0000y"}` fails at the script step with the NUL message, not at a later call.
- A timing test for item 5, with a generous bound so it is not flaky.
- `docs/language.md` (typed returns / record section): add one short "What JSON is accepted" list covering finite numbers, the safe integer range, no NUL, null means absent, unknown keys dropped, and duplicate keys keep the last value. Add one row to the `docs/grammar.md` validation catalog for the reserved field names. CHANGELOG entry under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: `for` iterates arrays only; remove line iteration over strings

Completed: 2026-12-06

A string is always a string (`design/2026-12-05-typed-records.md`, Model). `for x in <string>` splitting on newlines is the last place the language silently turns text into structure, so it goes. `for` keeps its syntax and iterates **typed arrays only**: an array field (`r.changes`), an array-typed binding or parameter, or a `for` iterator whose element is itself an array. To loop over lines, a script declares `returns { items: [string] }` and prints JSON. There is no compatibility mode, no deprecation warning, and no flag.

### Current behavior

- `for x in s` where `s` is any string (const, untyped param, call capture, env var) iterates lines via `linesOfDelimitedString` (`src/runtime/string-lines.ts`), with `\r\n` normalised and a trailing empty line dropped.
- The AST kind is `for_lines`. `docs/language.md` section `## for — iterate lines of a string or elements of an array` (anchor `#for-iterate-lines-of-a-string`) documents both. e2e `e2e/tests/135_for_string_lines.sh` covers lines.

### Required behavior

1. The validator rejects a `for` whose source is not statically an array type: `E_VALIDATE for iterates arrays only; "<name>" is a string. Have the producing script or prompt declare returns { items: [string] } and iterate that`. The `"<name>" is a string` part reads `is a record` for a record and `is an optional array field` for `x?: [T]`, keeping today's wording for those two if it already exists. Report it at the source token's line and column. Untyped def parameters, untyped call captures, const strings, `${…}` strings, and env refs all count as strings.
2. Delete the runtime line path: `src/runtime/string-lines.ts`, its import and branch in `node-workflow-runtime.ts`, and its tests. The runtime keeps a defensive error if a non-array source ever reaches it.
3. Rename the AST kind `for_lines` → `for_each` everywhere (parser, validator, formatter, graph, runtime, tests, docs table).
4. Migrate every orchestration-level line loop in the repo in the same commit. The running engineer loop imports one of them, so the repo must never be in a state where `.jaiph/*.jh` fails to compile:
   - `.jaiph/docs_parity.jh`: `list_docs_md_paths` becomes `returns { paths: [string] }` and prints JSON (for example, a `python3'''` body using `json.dumps(sorted(glob.glob("docs/*.md")))` wrapped as `{"paths": …}`). `main` iterates `list.paths`, drops the `if path != ""` guard, and passes `${list.paths}` (or a joined string from a script) to `docs_overview`. `.jaiph/engineer.test.jh` must still pass, so update its mocks if they return the old text shape.
   - `plugins/vscode/test/fixtures/current.jh` and `plugins/zed/test/fixtures/current.jh`: change `for item in status` to iterate a typed array, and update the plugins' expected tokens or snapshots.
   - grep all `*.jh`, `*.test.jh`, docs code blocks, `src/**/*.test.ts` jh snippets, `e2e/**`, and `examples/` (if present) for orchestration `for … in` over a non-array, and migrate each. Do not touch `for` inside script bodies (bash or Python loops are fine).
5. `e2e/tests/135_for_string_lines.sh` becomes a negative test: compiling a `for` over a string fails with the message from item 1. Keep e2e coverage of the array form (`e2e/for_arrays.jh`).

### Acceptance

- Validator tests for each string source kind in item 1 (const string, untyped param, untyped call capture, interpolated string, env ref), plus record and optional-array sources, each with line and column. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- `jaiph compile .jaiph` succeeds, and `jaiph test .jaiph` passes.
- `docs/language.md`: the section becomes `## for — iterate the elements of an array`. Keep `{: #for-iterate-lines-of-a-string}` as a second anchor so inbound links still resolve, and show the script `returns { items: [string] }` pattern for line lists. Update the intro sentence at the top of the page ("loops over lines of text or elements of an array"), the AST table row, and `docs/grammar.md` (EBNF comment and validation catalog). Update `docs/jaiph-skill.md` if it mentions line iteration, then run `npm run build` to regenerate `src/runtime/embedded-assets.ts`. In `design/2026-12-05-typed-records.md`, change the `for` row, which says "keeps today's line iteration", and add a dated note.
- CHANGELOG under Unreleased, marked **Breaking**, with a before/after migration snippet.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: optional is a type suffix `T?`, replacing `name?: T`

Completed: 2026-12-06

Optionality gets one spelling in one place, the type: `name: string?`. Today a record field is written `name?: T`. This task changes only the **spelling** of optional record fields. Optional values flowing through the program, `??`, optional parameters, and optional returns come in the next tasks, which build on this one. Typed records are unreleased, so there is no compatibility form.

### First: guard the loop's own programs

Commit 858b2b58 left `.jaiph/docs_parity.jh` failing to compile (fixed in 5bf521b8), which stops the engineer loop at its next start. `npm test` didn't catch it. Before the syntax change, add an integration test (for example `integration/jaiph-dir-compiles.test.ts`) that runs the built CLI's `compile` on `.jaiph/` and the `.jaiph/*.test.jh` suite, and fails on any diagnostic. Keep it fast by running `compile` only, plus `jaiph test .jaiph` with prompts mocked as they already are. Then run `jaiph compile .jaiph && jaiph test .jaiph` yourself before committing.

### Rules

1. A record field is optional when its type ends in `?`: `{ name: string?, verdict: "pass" | "fail"?, tags: [string]?, meta: Meta?, inner: { x: string }? }`. This applies in `type` declarations, inline types (`returns { … }`, typed params, typed channels, `const r: T`), and quoted `returns "{ … }"` strings. The shared type grammar lives in `src/prompt-schema.ts`, and the compiler and runtime both use it.
2. `?` is a suffix on the **whole** type of a slot. `"pass" | "fail"?` is an optional enum, and no parentheses are needed or accepted.
3. Errors, with line and column:
   - `name?: T`: `E_PARSE optional is written on the type: name: T?`
   - `[T?]`: `E_VALIDATE array elements cannot be optional`
   - `T??`: `E_PARSE`
   - `type X = T?` (an optional alias): `E_VALIDATE a type cannot be optional; write ? where the type is used`
4. The AST is unchanged where possible: `TypeField.optional` stays, and is set from the suffix. Runtime behavior is unchanged: absent or `null` input means absent, and canonical JSON omits absent fields. `describeSchema` still tells the agent `(optional)`.
5. The formatter emits `name: T?`. Old syntax doesn't format, because it fails to parse.

### Migration in the same commit

Rewrite every `name?:` record field in `src/**/*.test.ts` jh snippets, `test-fixtures/`, `e2e/`, `.jaiph/*.jh`, `docs/`, `design/2026-12-05-typed-records.md`, and `plugins/*/test/fixtures/` (plus plugin grammars if they highlight `?:`). `jaiph compile .jaiph` and `jaiph test .jaiph` must pass.

### Acceptance

- Parser and validator tests for rules 1–3, with line and column. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`). Formatter round-trip tests.
- Runtime tests unchanged except for spelling, and still green.
- `docs/language.md`, `docs/grammar.md` (EBNF), `docs/spec-typed-records.md`, the design doc (a dated note), and `docs/jaiph-skill.md` use `T?`; run `npm run build` to regenerate `src/runtime/embedded-assets.ts`. CHANGELOG entry under Unreleased, marked **Breaking**.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: optional values `T?` flow through the program; use them with `??`

Completed: 2026-12-06

> **Re-queued 2026-12-06.** The first attempt (run 12-39-27) wrote a plan, asked for confirmation, made no edits, and was archived by mistake (commit 7506d91f). Implement the whole task in one session, without asking. Working in increments inside the session is fine (AST, then parser and formatter, runtime, validator plus migration, flipping bare optional reads to `E_VALIDATE`, tests, docs), as long as everything is green before the final state. `.jaiph/**` needs no migration for this task: no `.jaiph` program uses optional fields.

Depends on the `T?` suffix task. Today an absent optional field silently reads as `""`, so a missing string and a present `""` look the same. Optional records and arrays can't be used as typed values (`"meta" is optional; read it as text or make it required`). New model: **`T?` is a static type.** An optional value can be stored or returned as it is. Every other use turns it into a definite value with `??` and a default of type `T`. **Anything else is a compile error.** There is no null, no narrowing, no `exists`, no `.?`, and no implicit `""`. Optional *parameters* and entry arguments are the next task.

```jaiph
type User = { name: string? }
type R = { title: string, user: User?, verdict: "pass" | "fail"?, tags: [string]?, meta: { owner: string }? }

def pick_name(r: R): string? {
  return r.user.name                 # optional chain → string?; allowed because the return type is optional
}

export def main() {
  const r = load()
  const name = r.user.name           # const carries string?
  log "hello ${name ?? "Josh"}"
  log "hello ${r.user.name ?? "Josh"}"
  const n = pick_name(r)             # string?
  if r.verdict ?? "pass" == "fail" { … }
  for t in r.tags ?? [] { … }
  const m = r.meta ?? { owner: "nobody" }   # m: { owner: string }
  const copy = { title: r.title, user: r.user }   # optional field of a literal: passed as is
  log "${r}"                         # whole record: absent fields omitted, no ?? needed
}
```

### Rules

1. **Optional sources** have type `T?`:
   - a field path in which **any** segment is optional. This is map semantics: `r.user.name` is `string?` when `user` or `name` is optional, and it is absent when any segment along the way is absent. No `.?` operator.
   - a `const` bound from an optional source
   - a call to a def declared `: T?`
   - a `for` iterator's field paths, by the same rule
2. **Optional slots** accept a `T?` value as it is, carrying absence:
   - a `const` initialiser
   - the value of an optional field in a record literal; an absent value omits the key
   - `return` in a def declared `: T?`
3. **Every other use needs `??`.** That covers `${…}` in any orchestration string, `if` / `match` subjects, call arguments (until the next task adds optional parameters, every parameter is a required slot), `return` in a def without `?`, `send` payloads, required record-literal fields, `for` sources, and `stdin`. A bare use is `E_VALIDATE "<path>" is optional; write <expr> ?? <default>`, which replaces today's `read it as text or make it required` and `make it required to iterate it` messages. Interpolating or passing a **whole** definite record (`${r}`, `f(r)`) is not a use of its optional fields.
4. **`<optional expr> ?? <default>`** has the definite type `T`, the declared one rather than the default's. `r.verdict ?? "pass"` keeps the enum type, and `r.meta ?? {…}` is a record. Errors, `E_VALIDATE` at the `??` column:
   - the left side is definite: `"<path>" is never missing; remove ?? and its default`
5. **Defaults:** a literal (`""`, `"pass"`, a number, `true` / `false`, `[]`, `[ … ]`, `{ … }`) or a bare name of a definite binding. A call, a prompt, an inline script, a nested `??`, or a parenthesised `(a ?? b).x` is `E_PARSE ?? default must be a literal or a name`. The default must be assignable to `T` under the existing assignability rules: an enum default must be one of its members, `[]` fits any array, and a record literal has exactly the declared fields. A mismatch uses the existing message, prefixed `default for "<path>": `.
6. **Precedence:** `??` binds tighter than `==`, `!=`, `=~`, and `!~`.
7. **Inside `${…}`,** a string-literal default parses: `"hi ${r.name ?? "anon"}"` and `"${name ?? ""}"`. The strict-interpolation task already made every `${` either a valid form or `E_PARSE`. Add `${<optional expr> ?? <default>}` (single spaces around `??`) to its list of valid forms, and keep `\$` escapes working inside a default string. Test an escaped `\"` and a `}` inside the default.
8. **Def return type `: T?`.** `def f(): T?` is allowed. In the body, `return` may give a `T?` or a `T`. If the body ends without `return`, that is the existing rule for typed defs; keep it.
9. **Runtime:** represent absence explicitly, never as `""`. For example, use a per-scope absent set or a sentinel distinct from every string, carried through const bindings and `: T?` returns (`StepResult.returnRecord` or the equivalent gains an absent flag). A path walk returns absent at the first absent segment. `??` yields the default when the value is absent, and otherwise the stored value. Record and array defaults are built with `src/runtime/kernel/build-literal.ts`. Field presence uses own-property checks (`Object.hasOwn`), never `in`.
10. **Formatter:** emits `a ?? b` and `): T?` with single spaces, and round-trips. `jaiph graph` shows expression text unchanged.

### Migration in the same commit

Rewrite every bare use of an optional value (`if r.name == ""`, `${r.opt}`, …) in `src/**/*.test.ts` jh snippets, `test-fixtures/`, `e2e/`, `.jaiph/*.jh`, `docs/`, and `plugins/*/test/fixtures/`. `jaiph compile .jaiph` and `jaiph test .jaiph` must pass.

### Acceptance

- Validator tests with line and column for every error in rules 3–5, including each use position in rule 3, plus positive tests for each slot in rule 2, each default kind in rule 5, map chaining through one and two optional segments, and `: T?` returns. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests, each with the value absent and present:
  - string, enum, array (`for` over `[]` runs zero times), and record defaults
  - a chained `r.user.name` with `user` absent, with `user` present and `name` absent, and with both present
  - an optional value through a const
  - a `: T?` def returning absent and present, used with `??` at the call site
  - an absent value in an optional literal field omitting the key
  - `${r}` still omitting absent fields
- **Presence matrix** (a table-driven runtime test, run on the typed-script path, the `prompt … returns` path (mocked), and the typed entry-argument path). For each optional field type `string?`, `number?`, `boolean?`, `"a" | "b"?`, `[string]?`, and `{ x: string? }?`, with defaults `"D"`, `7`, `true`, `"b"`, `["d"]`, and `{ x: "d" }`:
  - **present-empty input** (`""`, `0`, `false`, `"a"`, `[]`, `{}`): `f ?? default` yields the **stored value**, never the default. In particular, `{"name":""}` gives `""`, `[]` iterates zero times without using the default, and `{}` is a present record.
  - **present non-empty input:** yields the stored value.
  - **key absent (`{}`):** yields the default.
  - **`null` (`{"f":null}`):** yields the default; null means absent.
  - **nested `{"f":{"x":null}}`:** `f` is present, and `f.x ?? "d"` gives `"d"`.
  - **required twins** (`string`, `[string]`, `{ x: string? }`): `""`, `[]`, and `{}` are accepted with no runtime error, while absent or `null` fails with `missing required field "f"`.
  - **elements:** a `null` array element is always a type error (`f[0] expected string, got null`).
  - **canonical JSON:** `${r}` keeps present-empty values (`{"f":""}`, `{"f":[]}`, `{"f":{}}`) and omits absent or null ones.

  Today's behavior already matches these rules at the parse and canonical-JSON level (verified on 2026-12-06 against `dist/`). The new part is that a read through `??` must tell present-empty and absent apart.
- Formatter round-trip tests, and parser tests for rule 7.
- Docs:
  - `design/2026-12-05-typed-records.md`: replace the rows "Reading an absent optional field" and "Optional record or array fields", and add a dated note.
  - `docs/language.md`: dot-notation row, the `for` "Not iterable" row, and a new "Optional values" subsection with the example above.
  - `docs/grammar.md`: EBNF for `??` and `: T?`, and validation catalog rows.
  - `docs/spec-typed-records.md`: one paragraph on why use-site defaults beat null or narrowing.
  - `docs/jaiph-skill.md`: add an authoring-mistake bullet, "using an optional value without `??`". Then run `npm run build` to regenerate `src/runtime/embedded-assets.ts`.
- CHANGELOG under Unreleased, marked **Breaking**, with a before/after snippet.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: MCP and serve schemas from typed parameters and returns

Completed: 2026-12-06

Depends on the optional-parameters task. Typed entry-def parameters are parsed at the entry, but `jaiph mcp` advertises every parameter as a string in `tools/list` `inputSchema` (and `src/cli/shared/mcp-tools.ts` lists them all as `required`). `serve`'s OpenAPI document does not describe them either. The decisions below are made; implement them.

### Rules

1. **JSON Schema from types,** in one shared helper next to the type world (for example `src/type-json-schema.ts`), used by MCP and serve:
   - `string`, `number`, and `boolean` map to `{ "type": … }`.
   - An enum maps to `{ "type": "string", "enum": [ … ] }`.
   - `[T]` maps to `{ "type": "array", "items": … }`.
   - A record maps to `{ "type": "object", "properties": { … }, "required": [the non-optional fields, in declared order], "additionalProperties": false }`.
   - Named types are expanded inline, without `$ref`.
   - An untyped parameter is `{ "type": "string" }`.
2. **`inputSchema`:** each parameter's property comes from rule 1, and the top-level `required` lists only the required parameters, so `name: T?` parameters are left out. Existing `# <param>: text` descriptions stay.
3. **`tools/call` arguments:** a typed parameter accepts a JSON value of the declared shape (object, array, number, or boolean). For compatibility it also accepts a string holding that JSON. Both go through the existing strict entry check (`checkEntryArg`), so canonicalisation and errors are identical. A type error is a tool error result (`isError: true`) with the `argument "<name>": …` message, not a protocol error.
4. **Structured output:** a def declared with a definite record return type (`: T`, where `T` is a record) gets `outputSchema` (rule 1) in `tools/list`. Its successful result carries `structuredContent` (the canonical record) and a text content block with the same canonical JSON. Other return types, including `: T?`, arrays, and scalars, keep today's text-only result, because MCP requires `outputSchema` to be an object.
5. **serve:**
   - The OpenAPI request-body schema per def comes from rules 1–2.
   - Request bodies are checked with the rule 3 path, and fail with HTTP 400 and the message.
   - For a record-returning def, the run response also carries the canonical record as a JSON value. Pick a field name consistent with the existing response shape, and document it in the OpenAPI response schema.
   - HTTP MCP behaves exactly like stdio MCP.

### Acceptance

- Unit tests for the rule 1 schema helper, covering nested records, arrays of records, enums, optional fields, and named and imported types.
- MCP tests (stdio, plus HTTP via serve):
  - `tools/list` schemas: typed, untyped, and optional parameters, and `outputSchema` present only for record returns
  - `tools/call` with an object argument and with a JSON-string argument, both producing the same canonical result
  - a type error giving `isError` with the message
  - `structuredContent` on a record-returning def
- Serve tests: the OpenAPI document matches, a bad body gives 400, and a record-returning def's response includes the JSON value.
- e2e: extend an existing MCP or serve e2e script with one typed tool (object argument in, structured output back).
- Docs: `docs/mcp.md` and `docs/serve.md` cover typed parameters, optional parameters, and structured output. Move the follow-up in the design doc to an Implemented note. CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: optional parameters `name: T?` and strict entry arguments

Completed: 2026-12-06

Re-queued 2026-12-06. The first attempt (run 13-07-26) correctly stopped because `??` did not exist yet, but the flow archived it anyway (commit 7737c0f7). `??` and `T?` values landed in 5c674404, so this task is unblocked. Implement the whole task in one session, without asking.


Depends on the optional-values task (`T?`, `??`). Parameters become optional slots. Today an entry argument left off `jaiph run` is silently unbound (`bindEntryArgs` in `src/runtime/kernel/schema.ts` skips it).

```jaiph
def greet(name: string?) {
  log "hello ${name ?? "world"}"
}

export def main(target, who: string?) {   # `jaiph run x.jh repo` leaves who absent
  const r = load()
  greet(r.user.name)                 # optional → optional parameter: passed as is
  greet()                            # trailing optional argument omitted: absent
  greet(who)
}
```

### Rules

1. **Declaring a parameter optional:** a def or named-prompt parameter is optional when its type ends in `?`, as in `name: string?`, `r: Review?`, or `tags: [string]?`. There is no untyped optional form. The bare `name?` is `E_PARSE optional is written on the type: name: string?`, and so is `name?: T`.
2. **Optional parameters come after required ones:** `E_PARSE optional parameters must come after required ones`.
3. **Inside the body,** an optional parameter is a `T?` source. Every rule from the optional-values task applies, so it needs `??` except in optional slots.
4. **At call sites:**
   - An optional parameter is an optional slot: it accepts a `T?` or a `T` argument.
   - A required or untyped parameter needs `??` on an optional argument (already enforced).
   - Trailing optional arguments may be left out, and they are then absent.
   - Fewer arguments than the required parameters is `E_VALIDATE`; keep the existing arity message if one exists.
   - Scripts have no typed parameters, so a script argument always needs a definite value.
5. **Entry defs** (`jaiph run`, `jaiph mcp` `tools/call`, `jaiph serve` REST):
   - A missing required argument fails before any step runs with `missing argument "<name>"`, on the same path and with the same exit behavior as typed-argument errors.
   - A missing optional argument is absent. An explicit `""` is a present empty string for `string?`, and is a parse error for a record or array type (strict JSON rule).
6. **No declaration-site defaults:** `name: string? = "x"` and `name = "x"` stay `E_PARSE`, with the message pointing at `??` at the use site.
7. **Runtime:** absence passes through def-call arguments with the same representation as in the optional-values task, never as `""`.
8. **Formatter:** emits `name: T?` and round-trips.

### Migration in the same commit

Check `examples/*.jh` (for example, `examples/say_hello.test.jh` calls `hello.main()` with no argument on purpose: make that parameter `name_arg: string?` and keep the test's intended failure) and every e2e program for runs launched with fewer arguments than declared, and mark those parameters optional (with `??` at their uses). Do not edit `.jaiph/**` (your safety constraints forbid it): the maintainer migrates the `.jaiph/*.jh` entry defs after this lands. List in your reply each `.jaiph/*.jh` entry parameter that callers may omit. `jaiph compile .jaiph` must still pass.

### Acceptance

- Parser and validator tests with line and column for rules 1, 2, 4, and 6. Add them to `test-fixtures/compiler-txtar/` and refresh the snapshot (`UPDATE_SNAPSHOTS=1`).
- Runtime tests: an optional parameter absent, present, and omitted at the call; absence passed through two def calls; a record-typed optional parameter.
- Entry tests on `jaiph run`, MCP `tools/call`, and serve REST: a missing required argument fails with the message, a missing optional one is absent, and an explicit `""` behaves per rule 5.
- Docs: `docs/language.md` typed parameters; `docs/grammar.md` EBNF and validation catalog; the `docs/cli.md` entry-argument rule; `docs/jaiph-skill.md`, where the "parameter default value" mistake bullet now reads "use `name: T?` and `??`" (run `npm run build` afterwards); and a dated note in the design doc. CHANGELOG under Unreleased, marked **Breaking**.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

**Added 2026-12-06 after the MCP schemas commit (4b92472c).** That commit already landed part of this task, so build on it rather than duplicating it:
- `def f(x: T?)` already parses: `DefHeader.paramOptional` lists optional names, the MCP/serve schemas leave them out of `required`, and `bindEntryArgs` skips them. But `bindEntryArgs` treats an empty positional arg as absent (`args[i] === "" && optional.has(name)`), which breaks rule 5: an explicit `""` must be a present empty string for `string?`. Carry absence separately from `""` (for example, fewer positional args, or an explicit absent marker from the MCP/serve layer). Test `jaiph run f.jh ""`, MCP `"note": ""`, and serve `{"note": ""}` against a `note: string?` parameter, and check that each one is present and empty.
- A missing required MCP argument still gives the protocol error `missing or non-string argument(s) for tool "t": item`. "non-string" is stale now that typed arguments take JSON values. Use the rule-5 missing-argument message.
- Bug: the validator types a scalar-typed parameter as `string`. With `def f(n: number)`, all three of these fail with `expected number, got string`: `const m: number = n`, `const r: Out = { count: n }` where `type Out = { count: number }`, and `return { count: n }` from `def f(n: number): Out`. Record-typed parameters are fine. Give typed parameters their declared static type, including `T?` (which then needs `??`), and add validator tests for `number`, `boolean`, an enum, and an array parameter.

## Typed records: end-to-end tour program, docs consistency pass, CHANGELOG summary

Completed: 2026-12-06

Runs last in the typed-records series. Earlier tasks changed the language several times: the `T?` suffix, `??`, optional parameters, `for` over arrays only, JSON hardening, and MCP schemas. Each task updated docs locally. This task makes the whole consistent and proves the features work together.

### Required

1. **A tour program:** `e2e/typed_records_tour.jh` plus an e2e test script that runs it and asserts the exact output. The program must use, in one flow:
   - a named `type` used by a typed `script … returns T`
   - a mocked or scripted prompt `returns T`
   - a record literal with a call field
   - `for` over an array field and over `r.tags ?? []`
   - an optional chain with `??`
   - a def with an optional parameter, called with and without it
   - a `: T?` def
   - a typed channel `send`
   - canonical JSON output of a record with absent fields

   Use scripts, not live agents, so it is deterministic in CI. Also add `e2e/typed_records_tour.test.jh` with mocked prompts.
2. **A docs consistency pass:** `docs/language.md`, `docs/grammar.md`, `docs/spec-typed-records.md`, `docs/jaiph-skill.md`, `docs/mcp.md`, `docs/serve.md`, `docs/why-jaiph.md`, and `design/2026-12-05-typed-records.md`.
   - Every code sample compiles. Extract each `jaiph` fenced block and run `jaiph compile` on it, skipping blocks marked as intentionally invalid.
   - No old syntax remains: `name?:`, `as`, `for` over a string, bare optional reads, or an unescaped literal `${`.
   - The grammar EBNF matches the parser.
   - The validation catalog lists every new error message, word for word.
   - The design doc's Follow-ups list is reduced to what is truly open: async record literal fields, and array indexing and length.
   - Keep the skill under its 120 body-line cap, then run `npm run build`.
3. **CHANGELOG:** in Unreleased, merge the typed-records entries into one coherent group. Write the Summary as 3–5 short bullets on what users gain, in the style of the 0.16.3 entry, and mark the breaking changes clearly with a short migration list (`name?: T` → `name: T?`, `for` over lines → `returns { items: [string] }`, bare optional reads → `??`, a literal `${` → `\${`).

### Acceptance

- The new e2e script passes on macOS and Linux CI. `jaiph test e2e/typed_records_tour.test.jh` passes.
- `npm test` (including the docs tests), `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Breaking: string parameters take raw text on the command line; scalar parameters keep their declared type

Completed: 2026-12-06

Review findings on 65d95933 (optional parameters) and 4b92472c (MCP schemas), checked on a fresh build of HEAD. Implement all of it in one session, without asking.

**1. Raw text for string parameters on `jaiph run`.** Today a typed parameter takes one JSON value as text, so `def main(a: string)` rejects `jaiph run f.jh hello` with `argument "a": not valid JSON: Unexpected token 'h'…` and only accepts `'"hello"'`. An untyped `main(a)` takes `hello` as is. Adding a type to a parameter should not change how you quote it on a shell command line. The new rule for positional `jaiph run` arguments:
- `string`, `string?`, and string-literal enums (`"a" | "b"`): the argument is the raw text, never JSON-decoded. `jaiph run f.jh hello` binds `hello`, and `jaiph run f.jh '"hi"'` binds `"hi"` with its quotes. An enum checks the raw text against its members.
- `number`, `boolean`, records, and arrays: the argument is one JSON value, as today.
- `jaiph mcp` `tools/call` and `jaiph serve` REST are unchanged. They already carry JSON values (a string field is a JSON string).

**2. An explicit `""` is a present empty string for `string?`, not absent.** `def main(note: string?)` with `const n = note ?? "ABSENT"`: `jaiph run f.jh ""` currently logs `ABSENT`, but `docs/cli.md` already states the rule correctly. An omitted trailing argument is the only way to be absent on the command line. MCP already gets this right (`{"note": ""}` gives `""`, and `{}` gives absent), so keep it. Remove the `args[i] === "" && optional.has(name)` shortcut in `bindEntryArgs` (`src/runtime/kernel/schema.ts`). Carry "omitted" as fewer positional args, or as an explicit absent marker from the MCP/serve layer, never as `""`. For `number?`, records, and arrays, `""` stays a parse error.

**3. Bug: a scalar-typed parameter is statically typed `string`.** With `type Out = { count: number }` and `def f(n: number)`, each of these fails with `expected number, got string`:
- `const m: number = n`
- `const r: Out = { count: n }`
- `def f(n: number): Out { return { count: n } }`

Record-typed parameters are fine. Give every typed parameter its declared static type in the validator (`number`, `boolean`, enums, arrays, and `T?`, which then needs `??`).

**4. Message cleanup.**
- A malformed JSON argument currently leaks the engine's parser text (`not valid JSON: Unexpected token 'x', "x" is not valid JSON`). Say what was expected, for example `argument "n": expected number, got "x"`.
- Check that MCP's missing-required-argument error no longer says "missing or non-string argument(s)" (typed arguments are JSON values now), and use the `missing argument "<name>"` wording.

**Out of scope:** `.jaiph/**`. The maintainer migrates `gh_ci_passes.jh`, `prepare_release.jh`, and `security_review.jh` (entry parameters that callers omit) after this lands. `jaiph compile .jaiph` must still pass.

**Acceptance:**
- Runtime/CLI tests: `jaiph run` with `a: string` given `hello`, `'"hi"'`, and `""`; `note: string?` given nothing, `""`, and `x`; a string enum with a member and a non-member; `n: number` given `5`, `x`, and `'"5"'`; a record parameter given JSON.
- MCP and serve tests: `""`, an omitted optional, and a missing required parameter.
- Validator tests for item 3: one per scalar kind, plus an optional scalar needing `??`.
- Docs: `docs/cli.md` entry-argument rule, `docs/language.md` typed parameters, and the `docs/jaiph-skill.md` mistakes list (run `npm run build` afterwards). CHANGELOG under Unreleased, marked **Breaking** (string parameters no longer accept JSON-quoted text).
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: concurrent record literal fields with async

Completed: 2026-12-07

Design confirmed 2026-12-07. Design doc: `design/2026-12-05-typed-records.md`, "Follow-ups". Implement the whole task in one session, without asking.

Record literal fields run one at a time today. Allow `async` on a field value (`{ a: async f(), b: async g() }`) so a fan-out runs concurrently, and build the literal once every field has joined.

Semantics:
1. `async` is allowed on a call in a record literal field, at any nesting depth of the literal. Fields without `async` stay sequential and run in source order, interleaved with the async starts.
2. All async fields start in source order. The literal waits for every field, with no cancellation of the others when one fails.
3. If any field fails, the literal step fails with the error of the first failing field in source order (not the first to finish).
4. `catch` / `recover` on the literal step stays disallowed (keep the existing diagnostic). The existing E_VALIDATE for `async` in a literal (added in aafdce7e) is replaced by this feature; keep a diagnostic for `async` on anything that is not a call.
5. Each async field is its own child step in the run tree (progress, `run_summary.jsonl`), labelled with its field path (for example `a`, `meta.owner`).
6. Type checking is unchanged: an async field's static type is the callee's return type, and the joined literal is checked against an annotation (`const r: R = {…}`) or a typed return exactly like a sequential one.

Acceptance:
- Runtime tests: two async fields with sleeps run concurrently (wall time well under the sum); a failing field fails the literal with its error; with two failures, the earlier field in source order wins even when the later one fails first; a mix of async and plain fields; a nested literal with an async field; the run tree shows one child per async field.
- Validator tests: `async` on a non-call, and `catch` on the literal step.
- Formatter round-trip for `{ a: async f() }`.
- Docs: `docs/language.md` record literals and async; `docs/grammar.md`; the `docs/jaiph-skill.md` entry if it mentions literal fields (run `npm run build` afterwards); an Implemented note in the design doc. CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Typed records follow-up: array indexing and length

Completed: 2026-12-07

Design confirmed 2026-12-07: add indexing with an optional result, and a length form. Design doc: `design/2026-12-05-typed-records.md`, "Follow-ups". Implement the whole task in one session, without asking.

Today `for` is the only way to reach array elements. Add:

1. **Indexing `xs[i]`** on any array-typed value (a const, a field path such as `r.list`, or a parameter). The result has the static type `T?` for an element type `T`, so a definite use needs `??`, exactly like an optional field: `r.list[0] ?? "none"`, `r.items[0].name ?? ""` (chaining maps over absence, with no `.?`).
   - The index is a non-negative integer literal or a `number`-typed name.
   - An out-of-range, negative, or non-integer index gives absent at runtime, never a failure.
   - Indexing a non-array type is E_VALIDATE, and so is a non-number index.
   - Indexes chain: `m[0][1] ?? ""` on `[[string]]`, `r.rows[0].cells[2]`.
2. **Length `xs.length`** on an array-typed value, with the static type `number` (definite, no `??`). `.length` is only valid on arrays: on a record it is ordinary field access (a field named `length` keeps working), and on a string it is E_VALIDATE. On an optional array (`r.tags` of type `[string]?`), `r.tags.length` maps to `number?`, so you write `r.tags.length ?? 0`.
3. Both work everywhere a field path works today: interpolation (`"${r.list.length}"`, `"${r.list[0] ?? "-"}"`), `if`/`match` subjects, call arguments, record literal fields, `return`, and `send`.

Acceptance:
- Runtime tests: in range, out of range, negative, non-integer number index, a `number` const index, nested indexing, indexing through an optional field, `.length` on an empty array, `.length` on an optional array with `??`, and a record with a field named `length`.
- Validator tests: a bare `xs[0]` without `??` is an error, and so is indexing a string, a string index, and `.length` on a string.
- Formatter round-trip.
- Docs: `docs/language.md` field paths and the optional-values section; `docs/grammar.md` EBNF and the validation catalog; the `docs/jaiph-skill.md` mistake list where it says `for` is the only access path (run `npm run build` afterwards); an Implemented note in the design doc. CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## List comprehensions `[expr for x in xs if cond]` with per-element `async`

Completed: 2026-12-07

Design agreed 2026-12-07. Implement the whole task in one session, without asking.

Add a list comprehension, the value-producing form of `for`. It maps an array to a new array, with an optional filter. The block `for` stays the form for side effects. There are no lambdas; the element part is an ordinary expression.

```jaiph
const names   = [f.name for f in r.files]
const reviews = [review(f) for f in r.files]                 # one step per element, in order
const fast    = [async review(f) for f in r.files]           # concurrent; results in input order
const rows    = [{ path: f.path, owner: f.meta.owner ?? "-" } for f in r.files]
const src     = [f.path for f in r.files if f.kind == "src"]
```

Semantics:
1. **Grammar:** `"[" elem_expr "for" IDENT "in" source [ "if" subject_ref if_op if_operand ] "]"`.
   - The source is any array-typed value a block `for` accepts: a name, a field path, an index, or a `?? []` coalesce.
   - The element expression is anything allowed as a record-literal field value: a field path, a `??` coalesce, a literal, a record or array literal, a string with interpolation, a call, or `async` plus a call.
   - The filter reuses the `if` condition exactly (`==`, `!=`, `=~`, `!~` against a string or regex), with the loop variable in scope. Add no new operators.
   - The loop variable is scoped to the comprehension.
   - Allowed wherever an array literal is: `const`, `return`, call arguments, record-literal fields, and `send`.
2. **Typing:**
   - The result is `[T]`, where `T` is the element expression's static type. An array cannot hold absent values, so a `T?` element (an optional field, an index) is E_VALIDATE unless coalesced: `[f.owner ?? "-" for f in xs]`.
   - The source must be an array. An optional array source needs `?? []`, like a block `for`.
   - With an annotation (`const xs: [Item] = [...]`), the result is checked like an array literal.
3. **Sequential:** without `async`, elements are evaluated in input order. A filtered-out element runs no step. A step in the element (a call or prompt) is a child step in the run tree, labelled with its index (`[0]`, `[1]`, …). An empty source gives `[]`.
4. **Per-element `async`** (`[async f(x) for x in xs]`) follows the join rules of async record-literal fields (commit 993b37ee); reuse that builder rather than writing a second one.
   - Elements start in input order, and the comprehension waits for all of them, with no cancellation.
   - Results stay in input order.
   - A failure reports the error of the first failing element by index.
   - The filter is evaluated before an element starts.
   - `catch` / `recover` on the comprehension step is disallowed, as for literals.
5. **Concurrency cap:** add a config key `run.max_async` (positive integer; default 8) that limits how many `async` branches run at once, for comprehensions and for async literal fields (and `async` statements, if they share the scheduler; say in the docs whether they do). Waiting branches start in input order as slots free up. Document it in `docs/configuration.md` and wherever config keys are listed.
6. **Formatter:** round-trips; a long comprehension stays on one line (no wrapping rule yet).

Two small index diagnostics to fix in the same pass (review of dc7ef5d0):
- An index that is an untyped const (`const i = 1` then `xs[i]`) fails with `index "i" must be a non-negative integer or a number`. Add the hint: `declare it const i: number = 1`.
- `r.xs["a"] ?? ""` fails with `E_PARSE ?? needs an optional value on the left`. Report the real problem: `an index must be a non-negative integer literal or a number-typed name`.

Acceptance:
- Parser and validator tests: every grammar form above; a `T?` element without `??`; a non-array source; an optional source without `?? []`; the loop variable not visible after the comprehension; `async` on a non-call; `catch` on the step.
- Runtime tests:
  - sequential order
  - the filter (a skipped element runs no step)
  - an empty source
  - async elements run concurrently (wall time well under the sum)
  - results stay in input order when later elements finish first
  - first-by-index failure when a later element fails first
  - `run.max_async = 2` with 5 sleeping elements takes about three rounds
  - run-tree labels `[i]`
  - a comprehension inside a record literal and as a call argument
- An e2e test with a mocked prompt fan-out: `[async prompt … for f in files]`.
- Docs:
  - `docs/language.md` (a Comprehensions section next to `for`)
  - `docs/grammar.md` EBNF and the validation catalog
  - `docs/jaiph-skill.md`: add "map a list with a comprehension, not a for that appends"; run `npm run build` afterwards
  - the design doc Follow-ups
  - CHANGELOG under Unreleased
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Join an array into a string: `xs.join(sep)`

Completed: 2026-12-07

Design agreed 2026-12-07. Implement the whole task in one session, without asking.

An array in `${…}` prints as canonical JSON. Building prompt text from a list (one file per line, comma-separated names) has no clean form. Add `xs.join(sep)`, next to `xs.length`:

```jaiph
log "files: ${r.files.join(", ")}"
const listing = """
  Review these files:
  ${[f.path for f in r.files].join("\n")}
"""
```

Semantics:
1. `xs.join(sep)` is valid on an array-typed field path (a name, field path, or index result) wherever `xs.length` is: in `${…}`, `const`, `if`/`match` subjects, call arguments, literal fields, `return`, and `send`. Inside `${…}` it may also wrap a comprehension (`${[… for …].join(", ")}`) once the comprehension task lands. If that one lands later, add the form there.
2. `sep` is a double-quoted string literal (the ordinary escapes, so `"\n"` is a newline; no interpolation inside the separator) or a `string`-typed name.
3. The element type must be `string`, `number`, `boolean`, or a string enum. Numbers and booleans print as their canonical JSON text. Record or array elements are E_VALIDATE: `join needs scalar elements; map them first, for example [x.name for x in xs].join(", ")`.
4. The result type is `string`. On an optional array (`[string]?`), `.join` maps to `string?`, so `r.tags.join(", ") ?? ""`. An empty array gives `""`.
5. Like `.length`, `.join` is array-only: on a record, a field named `join` stays ordinary field access (`r.join` without a call), and `.join(…)` on a string or record is E_VALIDATE.


**Also in this task: binding a name to another name.** `const r2 = r` inside a def fails with `E_PARSE invalid const value; expected a string, number, call, prompt, match, or script`, so a record (or any value) cannot be given a second name without a call. Allow `const NAME = OTHER` and `const NAME: T = OTHER`, where `OTHER` is a bare name or a field path (`const owner = r.meta.owner ?? "-"` already works through `??`). The new name gets the static type of `OTHER`, including `T?`, which then needs `??` at its uses. Add parser, validator, and runtime tests: a record, a string, an optional field, and an annotation mismatch (E_VALIDATE).

Acceptance:
- Validator and runtime tests: string, number, and enum elements; record elements rejected; `"\n"` and `", "` separators; a name separator; an empty array; an optional array with `??`; a record with a `join` field; `.join` on a string rejected; inside `${…}` and in a triple-quoted prompt body.
- Formatter round-trip.
- Docs: `docs/language.md` (next to `.length`), `docs/grammar.md`, `docs/jaiph-skill.md` (run `npm run build` afterwards), and CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Allow `??` in record and array literal values

Completed: 2026-12-07

Found reviewing 56bdc888 (comprehensions), 2026-12-07. Implement the whole task in one session, without asking.

A `??` coalesce is rejected as a record-literal field value: `const v = { o: f.o ?? "-" }` fails with `E_PARSE expected a field name in record literal (e.g. { name: value })`, pointing at the `??`. The same happens in an array literal element (`[{ o: f.o ?? "-" }]`) and in a comprehension element (`[{ p: f.p, o: f.owner ?? "-" } for f in r.files]`), which is the main way to build rows from optional fields. `??` already works in `const`, `${…}`, `if`/`match`/`for` subjects, `send`, `stdin`, and call arguments. Literal values are the remaining gap.

Allow `<field path> ?? <default>` (the same left and right forms as elsewhere: the default is a literal, a record or array literal, or a bare name) as:
1. a record-literal field value, at any nesting depth
2. an array-literal element
3. a comprehension element, and a field inside a comprehension's record element

Allow it in every literal position (`const`, `return`, call arguments, `send`, record fields, comprehension elements), not only in producing positions.

Typing is the same as elsewhere: the result is the definite `T`, and the default must be assignable to `T`. A field declared `T?` in the target type can take either a coalesced or a bare optional value (bare passes absence through, as today).

Acceptance:
- Parser and validator tests: each position above; a nested literal; a default of the wrong type (E_VALIDATE); a call as the default (still E_PARSE `?? default must be a literal or a name`).
- Runtime tests: a present and an absent value in a record field, an array element, and a comprehension row (`[{ p: f.p, o: f.owner ?? "-" } for f in fs]` with one owner absent).
- Formatter round-trip.
- Docs: `docs/language.md` record literals and comprehensions (add the row-building example), and the `docs/grammar.md` literal value EBNF and the `??` positions note. CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Publish jaiph to npm from the release workflow; make `jaiph use` npm-aware

Completed: 2026-12-07

Agreed 2026-12-07. Implement the whole task in one session, without asking. Do not publish anything and do not push tags: the maintainer enables npm trusted publishing and cuts the first release. This task prepares everything so that pushing a `v*` tag publishes.

Context: `jaiph` exists on npm (owned by the maintainer) but is stuck at 0.7.0, so `npm i -g jaiph` installs an ancient version. A tarball from the current tree already works: `npm pack`, then `npm i -g --prefix <tmp> ./jaiph-*.tgz`, then `jaiph run` succeeds. npm is a second install channel. The curl / PowerShell installers (signed standalone binaries, no Node needed) stay the primary route and are unchanged.

1. **`package.json`:**
   - `engines.node`: find the real minimum by running the unit tests and one `jaiph run` on candidate versions (CI uses 20; check whether 18 works). Set it to the lowest version that passes, and document it.
   - `repository` (`git+https://github.com/jaiphlang/jaiph.git`, or whatever `git remote get-url origin` says), `homepage` (`https://jaiph.org`), `bugs`, `license` (match `LICENSE`), `keywords`, and `description`, if any are missing.
   - `prepublishOnly: npm run build`.
   - Check that `files` ships what the runtime needs (`embedded-assets`, runtime kernel scripts) and nothing else: no tests, maps only if wanted, no `e2e`, `docs`, or `.jaiph`. Report the `npm pack --dry-run` file count and size before and after in your final reply.
2. **`release.yml`: a new `publish-npm` job** that needs the same gates as `release` (CI passed, build).
   - On a `v*` tag: check that the `package.json` version equals the tag without the `v` (fail otherwise), then run `npm publish --provenance --access public` with `permissions: id-token: write, contents: read`, authenticated by npm trusted publishing (OIDC). No `NPM_TOKEN`. Use the Node version npm trusted publishing requires (it needs npm >= 11.5; use Node 22 or later, or upgrade npm in the job), and add a comment saying so.
   - On the `nightly` branch: publish a prerelease `X.Y.Z-nightly.<YYYYMMDD>.<shortsha>` (computed with `npm version --no-git-tag-version`, not committed) under `--tag nightly`, never `latest`.
   - Add a guard so a fork or PR never publishes (`if: github.repository == '<owner>/jaiph'`).
3. **CI smoke test** (in `ci.yml`, Linux and macOS): `npm pack`, install the tarball globally into a temp prefix, then run `jaiph --version` (it must equal `package.json`) and one real workflow with a script step and a typed parameter, through the installed bin, not `dist/`. This catches a broken `files` list or a missing shebang before release.
4. **`jaiph use` is npm-aware** (`src/cli/commands/use.ts`): detect when the running CLI came from an npm global install (its real path is under the npm global prefix or a `node_modules/jaiph` directory), and in that case do not download a binary into `~/.local/bin`. Print the equivalent command (`npm i -g jaiph@<version>`, or `jaiph@nightly`) and exit non-zero, unless `--force` or `JAIPH_INSTALL_COMMAND` is set. Add unit tests for the detection, both ways.
5. **Docs:** README install section and `docs/cli.md` / the getting-started page list both routes: curl / PowerShell (recommended, no Node) and `npm i -g jaiph` / `npx jaiph` (needs Node >= N). Add a short "two installs on PATH" note (`which -a jaiph`). In `docs/contributing.md` release section, explain that a `v*` tag now also publishes to npm through trusted publishing, and what the maintainer must configure (point at the steps; the maintainer has them). CHANGELOG under Unreleased.

Acceptance:
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- `npm pack --dry-run` lists only intended files.
- `actionlint` (if available; otherwise a careful YAML review) passes on the changed workflows.

## Numeric comparisons `<` `<=` `>` `>=` in conditions

Completed: 2026-12-07

**Resumed 2026-12-07.** The first attempt (run 13-16-42) stalled and then hit the Claude session limit before finishing. Its partial work is still in the working tree: about 650 changed lines across 31 files, plus new files `src/runtime/kernel/condition-eval.ts`, `src/parse/numeric-if.test.ts`, `src/transpile/validate-numeric-if.test.ts`, `src/runtime/kernel/node-workflow-runtime.numeric-if.test.ts`, and `src/runtime/kernel/node-workflow-runtime.string-comprehension-prompt.test.ts`. Start by reading `git status` and `git diff`. Keep what is correct, fix what is not, and finish every acceptance item below, including the comprehension inside `${…}` part. Implement the whole task in one session, without asking.

Design agreed 2026-12-07: comparisons yes, general arithmetic no (computation stays in scripts). Implement the whole task in one session, without asking.

Agents return scores and counts, and the program needs to branch on them. Today `if` has only `==`, `!=`, `=~`, and `!~` against a string or regex operand, so comparing two numbers needs a script round trip. Add ordering comparisons on numbers:

```jaiph
const r = prompt review(diff) returns "{ score: number, issues: [{ severity: number, note: string }] }"
if r.score < 7 { … }
if r.issues.length > 0 { … }
const risky = [i.note for i in r.issues if i.severity >= 3]
```

Semantics:
1. **Operators:** `<`, `<=`, `>`, and `>=` join `if_op` in `if`, `else if`, and comprehension filters (the shared condition parser in `src/parse/if-condition.ts`).
2. **Operands:** the left side is the existing subject form (a name, field path, index, `.length`, or a `??` coalesce). The right side is a number literal (integer or decimal, optionally negative: `7`, `0.5`, `-1`) or a `number`-typed name or field path. Both sides must have the static type `number` (E_VALIDATE otherwise, for example `"r.title" is a string; < compares numbers`). An optional side needs `??` (`if r.score ?? 0 < 7`), as everywhere.
3. **Equality on numbers:** `==` and `!=` with a number literal on the right (`if r.count == 0`) compare numerically, so `1.0 == 1` is true. Today the right side of `==` must be a string. A string literal compared against a number subject stays an E_VALIDATE type error. String `==` is unchanged.
4. **Runtime:** compare as JSON numbers (IEEE doubles), exactly as stored in the canonical value. No coercion from strings: a number reaches a comparison only through a typed value.
5. **`match` arms:** add numeric patterns only if it falls out cheaply (`match r.score { 0 => …, _ => … }` for equality). Ordering patterns in `match` are out of scope.
6. **No arithmetic:** `+ - * /` stay unsupported. The E_PARSE for an operator in a condition should say: `arithmetic is not supported; compute it in a script`.


**Also in this task (review of a79f0dca, 2026-12-07): a comprehension inside `${…}`.** The `join` task asked for `${[f.path for f in r.files].join(", ")}` once comprehensions existed, and they landed first, but the form is still rejected: `log "x=${[f.path for f in r.files].join(";")}"` gives `E_PARSE unexpected content after log string: ';")}"'`. Allow a comprehension as the base of an interpolated path inside `${…}`, followed by `.join(sep)` or `.length` (a bare comprehension in `${…}` prints canonical JSON like any array). The string scanner must treat the brackets and quotes inside `${…}` as part of the reference. Add tests in a `log` string, a triple-quoted prompt body, and a `const` string, with a filter and with a `"` separator inside the comprehension.

Acceptance:
- Parser tests: every operator, negative and decimal literals, a name on the right, `??` on the left, and a comprehension filter.
- Validator tests: a string subject with `<`; a string literal against a number subject; an optional subject without `??`; `==` with a number literal.
- Runtime tests: each operator at the boundary (`7 < 7` is false, `7 <= 7` is true); a decimal; a negative number; `.length > 0` on an empty and a non-empty array; a field-path-to-field-path comparison; a filter `[x for x in xs if x.n >= 2]`.
- Formatter round-trip.
- Docs: `docs/language.md` `if` and the comprehension filter; the `docs/grammar.md` `if_op` / `if_operand` EBNF and the validation catalog; the `docs/jaiph-skill.md` mistake list ("compare numbers with < > directly; compute in a script"; run `npm run build` afterwards). CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Editor support: tree-sitter grammar and VS Code / Zed plugins cover the 0.17 language

Completed: 2026-12-07

Release prep for 0.17.0, 2026-12-07. Implement the whole task in one session, without asking. Do not bump any versions: the release workflow does that.

The tree-sitter grammar (`grammars/tree-sitter-jaiph/grammar.js`, used by the Zed plugin) was last changed on 2026-11-14, before typed records. `npx tree-sitter parse e2e/typed_records_tour.jh` and `e2e/comprehensions.jh` produce ERROR nodes. The VS Code TextMate grammar (`plugins/vscode/syntaxes/jaiph.tmLanguage.json`) has no rules for `type` declarations or `??`, and the plugin fixtures (`plugins/vscode/test/fixtures/current.jh`, `plugins/zed/test/fixtures`) exercise none of the new syntax.

Cover everything the compiler accepts today (`docs/grammar.md` is the reference):
- **Type declarations:** `type Name = { … }` with scalars, string enums, nested records, arrays `[T]`, the optional suffix `T?`, and named and imported types (`lib.Review`). Unquoted `returns Name` and quoted `returns "{ … }"`. Typed parameters `name: T` / `name: T?`, and def return types `def f(): T` / `: T?`. Typed channels.
- **Values:**
  - record and array literals, including `async` fields
  - `const x: T = …` annotations
  - `const a = b` aliasing
  - `??` coalesce in every position, including inside literals
  - comprehensions `[expr for x in xs if cond]`, with `async` elements
  - field paths with indexing `xs[0]`, `xs[i]`, `m[0][1]`, `.length`, and `.join(sep)`, also inside `${…}`, including `${[… for …].join(", ")}`
- **Conditions:** `<`, `<=`, `>`, `>=`, number literals (including negative and decimal) on the right of `if` / `else if` / comprehension filters, and `==` against a number.
- **Strings:** the `\$` escape and strict `${…}` interpolation.

Requirements:
1. Tree-sitter: update `grammar.js`, regenerate, and add corpus tests under `grammars/tree-sitter-jaiph/test/corpus` for each form above. `npx tree-sitter parse` of every `e2e/*.jh` and `examples/*.jh` file, and of `plugins/vscode/test/fixtures/current.jh`, must produce no ERROR or MISSING nodes. Add an integration test that enforces this over those directories, so the grammar can't silently fall behind the compiler again; skip it with a clear message if the tree-sitter CLI is unavailable.
2. Zed: update `plugins/zed/languages/jaiph/highlights.scm` (and indents/brackets if present) so the new node types are highlighted (types as types, `??` and comparisons as operators, `type` / `for` / `in` / `if` / `async` as keywords). Extend `plugins/zed/test/highlights.test.mjs` fixtures.
3. VS Code: add TextMate rules for the same constructs, and extend `plugins/vscode/test/fixtures/current.jh` with every form above. It must still compile with the current CLI (the existing compile test). Add grammar tests in `plugins/vscode/test/grammar.test.ts` for the new scopes.
4. Run each plugin's own test suite (`npm test` in `plugins/vscode`, `plugins/zed`, and `grammars/tree-sitter-jaiph`), plus the repo gate: `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh`.
5. CHANGELOG under Unreleased: one bullet ("Editor support: highlighting and parsing for typed records, optional values, comprehensions, indexing, and numeric comparisons in VS Code and Zed").

## fold: `xs fold (acc: T = init, x) { return … }`

Completed: 2026-12-08

Design agreed 2026-12-08, for 0.17.0: postfix `fold`, shaped like `recover`, with a required typed accumulator and starting value. No assignment. Implement the whole task in one session, without asking.

Every binding in Jaiph is immutable, and this keeps it that way. The one gap is a loop where each round needs the previous round's result (a rolling summary, a draft refined document by document, a plan updated after each step). A comprehension can't express it, because its elements are independent. A script can carry state but can't call prompts. Close the gap with a postfix `fold` on an array:

```jaiph
const summary = r.chunks fold (acc: string = "", chunk) {
  const s = prompt "Summary so far: ${acc}. Extend it with: ${chunk}"
  return "${acc}\n${s}"
}

const plan = r.steps fold (acc: Plan = { done: [], notes: "" }, step) {
  const r2 = apply_step(acc, step)
  return r2
}
```

Semantics:
1. **Form:** `SOURCE fold (ACC: T = INIT, X) { body }`, valid wherever a value-producing call is (`const`, `return`).
   - `SOURCE` is an array-typed name, field path, or index, or `… ?? []` for an optional array.
   - The accumulator comes first.
   - The type annotation `: T` and the starting value `= INIT` are both required (E_PARSE: `fold needs a typed accumulator with a starting value: fold (acc: T = init, x)`).
   - `T` is any type expression or named type, and must not be optional: `T?` is E_VALIDATE. Use a definite type with a definite starting value instead.
   - `INIT` takes the same forms as a `??` default (a string, number, or boolean literal, a record or array literal, or a bare name) and must be assignable to `T` (E_VALIDATE otherwise).
2. **Bindings:** in each round, `ACC` (type `T`) and `X` (the element type) are fresh immutable bindings. `ACC` holds `INIT` in the first round, then the previous round's return value. Neither is visible after the fold. Nothing is ever reassigned.
3. **`return` in a fold body returns the next accumulator**, not from the enclosing def.
   - Its value must be assignable to `T`. `return acc` keeps the value.
   - Every path through the body must `return` (E_VALIDATE otherwise, like a typed def).
   - Document this difference from a def body explicitly in `docs/language.md`, next to `catch` / `recover`.
4. **Result:** the fold's value has type `T`: the last returned accumulator, or `INIT` for an empty source.
5. **Strictly sequential.** `async` anywhere in the body is E_VALIDATE. Each round is a child step in the run tree, labelled `[i]`, and the fold itself is one step.
6. **Failure:** a failing step fails the fold. `catch` / `recover` on steps inside the body work as usual. `catch` / `recover` on the fold itself is E_PARSE (bind the inputs first), like record literals.
7. **Nested folds:** an inner fold's `return` belongs to the inner body. An inner body can read the outer `acc` and `x`.
8. **Not included:** an early exit (`break acc`), and `map` / `filter` in this postfix form (comprehensions cover them).

Acceptance:
- Parser tests: the form in `const` and `return`; a missing annotation or starting value; `catch` on the fold; `fold` after a field path, an index, and `?? []`.
- Validator tests:
  - `T?` accumulator, starting value of the wrong type
  - a path without `return`, a `return` of the wrong type
  - `async` in the body
  - `acc` / `x` used after the fold
  - a non-array source, an optional source without `?? []`
  - a nested fold
- Runtime tests:
  - string accumulation over three elements
  - a record accumulator
  - an empty source gives `INIT`
  - `return acc` keeps the value
  - order is sequential
  - a failing round fails the fold (and later rounds don't run)
  - `catch` inside the body
  - a nested fold
  - run-tree labels `[i]`
  - a prompt in the body (mocked)
- An e2e test: a rolling summary over three chunks with a mocked prompt.
- Formatter round-trip.
- Editor support: the tree-sitter grammar (a corpus test, and `no-errors` still passes), Zed highlights (`fold` as a keyword), and the VS Code TextMate grammar and fixture `current.jh` (add a fold).
- Docs:
  - `docs/language.md`: a `fold` section next to comprehensions, plus the `return` note
  - `docs/grammar.md`: EBNF and the validation catalog
  - `docs/jaiph-skill.md`: "carry state across steps with fold; there is no mutation"; run `npm run build` afterwards
  - the design doc Follow-ups
  - CHANGELOG under Unreleased: the package version is already 0.17.0, so write it under `# Unreleased`; the release workflow merges it into 0.17.0
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh`, and `npm test` in `plugins/vscode`, `plugins/zed`, and `grammars/tree-sitter-jaiph` pass.

## Parameter defaults `name: T = default`

Completed: 2026-12-08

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

## Run tree: steps inside a fold round or comprehension element keep their names

Completed: 2026-12-08

Review of 5117c0d1 (fold), 2026-12-08. Implement the whole task in one session, without asking. The package version is already 0.17.0, so write the CHANGELOG entry under `# Unreleased`.

**1. Step names are lost.** Inside a fold body, every step is renamed to the round index. With this body:

```jaiph
const s = r.chunks fold (acc: string = "", c) {
  const u = up(c)
  return "${acc}${u}"
}
```

the `up` script runs as `script [0]`, `script [1]`, … (`run_summary.jsonl`: `"func":"[0]","kind":"script","name":"[0]"`), and a def call in the body shows as `def [0]`. There is no per-round node. A body with several steps shows several `[0]` lines, and the real names are gone from the progress tree, `run_summary.jsonl`, and anything built on them (serve run trees, OTEL/Sentry step names). Check whether comprehension elements (`[review(f) for f in xs]`, sync and `async`) have the same problem, and fix both the same way.

Wanted:
- Each fold round is its own node in the run tree, labelled `[i]`, and the steps inside it are its children with their normal names (`script up`, `def add`, `prompt …`).
- A comprehension element whose expression is a single call keeps the call's name and carries the index: show it as `review [0]`, or as `[0]` with the named call as its only child, whichever fits the existing tree code better. Say which in the docs.
- `run_summary.jsonl` STEP_START / STEP_END carry the real `func` / `name` plus the index (for example an `index` field, or the `[i]` parent), so tools can group by round.
- Failure output names the failing step: `✗ script boom` under `[1]`, not `✗ script [1]`.

**2. `catch` / `recover` on a fold** currently gives the generic `E_PARSE not a statement; put the command in a script`. Report the intended message: `catch / recover cannot attach to a fold; bind its inputs first or catch inside the body`.

Acceptance:
- Runtime tests: fold with two steps per round (both names present under each `[i]`); a nested fold; sync and async comprehensions with a call element (names kept); a failing step inside a round (the failure names the step).
- The `run_summary.jsonl` shape is pinned in a test.
- An e2e progress-tree snapshot for one fold and one comprehension.
- A parser test for item 2.
- Docs: the run-tree / progress section in `docs/language.md` (fold and comprehensions). CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Security: `jaiph install` must refuse a symlinked `.jaiph`, `.jaiph/libs`, or `libs.lock`

Completed: 2026-12-10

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

## Security: workspace detection must skip an ancestor marker owned by another user

Completed: 2026-12-10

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

## Security: `POST /mcp` must authorize on the same parsed message the MCP engine runs

Completed: 2026-12-10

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

## Security: SSE mode of `GET /runs/{id}/events` must verify the run journal

Completed: 2026-12-10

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

## Security: a failed workflow leader spawn must not crash `jaiph serve` or leave temp files

Completed: 2026-12-10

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

## Security: redact credentials before truncating journal previews and excerpts

Completed: 2026-12-10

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

## Security: strip terminal control sequences from model and caller text on the operator's terminal

Completed: 2026-12-10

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

## Security: prompt answer text must not be able to forge runtime events

Completed: 2026-12-10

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

## Security: data equal to the absent-argument marker must not drop a nested def's argument

Completed: 2026-12-10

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

## Security: release installers must refuse a signed binary of a different version than requested

Completed: 2026-12-10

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

## Security: send anti-framing headers on `/docs` and `/openapi.json` in `jaiph serve`

Completed: 2026-12-10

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

## Agent backends: a usage limit ends the prompt with status `limit` and is not retried

Completed: 2026-12-12

Context: Jaiph Factory needs to move work to another account when one account reaches its plan limit (design: `docs/credentials.md` in the jaiph-factory repository, "Changes in Jaiph"). Today Jaiph cannot tell a usage limit from any other failure.

### Problem

Every non-zero backend exit, Codex HTTP error or spawn failure is retried with the same backend and the same credential, with delays of 15s, 1m, 10m, 30m and 2h (`src/runtime/kernel/prompt-retry.ts`, used around `src/runtime/kernel/node-workflow-runtime.ts` 2509-2520 and 2798-2830). When the failure is a usage limit, such as Claude's "usage limit reached" or an HTTP 429 quota error from the Chat Completions API in `prompt-codex.ts`, every retry fails the same way, and the run holds its slot for about 2h41m. A caller cannot tell from the journal that the cause was a limit, or when it resets.

### Required behavior

- Each backend recognises its usage-limit failure:
  - claude: the stream's error or result text that reports a usage or rate limit, and the reset time it gives when it gives one.
  - codex: HTTP 429 with a quota or rate-limit error body, and `retry-after` or the reset header when present.
  - cursor: the equivalent message from `cursor-agent`, if it has one; otherwise no change for cursor, documented as such.
- A prompt that fails on a usage limit ends with `PROMPT_END` status `limit`, carrying `resets_at` (ISO 8601) when the backend reported one, and is not retried.
- The prompt's failure, as a script or a `catch` sees it, says that it was a usage limit and when it resets, so a workflow can branch on it.
- Every other failure keeps today's retry behavior. `JAIPH_PROMPT_RETRY=0` and `JAIPH_PROMPT_RETRY_DELAYS` keep their meaning.

### Acceptance criteria

- Tests, each failing on the current code:
  - A fake claude backend that prints a usage-limit message: one attempt only, `PROMPT_END` status `limit`, `resets_at` parsed when present.
  - A fake Chat Completions server answering 429 with a quota error: one attempt, status `limit`, `resets_at` from the header.
  - A fake backend that fails with an ordinary error is still retried on the configured schedule.
- `docs/configuration.md` (prompt retries) and the journal event reference document status `limit` and `resets_at`.
- CHANGELOG entry under `# Unreleased`.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Serve: `GET /usage` and `jaiph usage --json` report the credential's usage

Completed: 2026-12-12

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

## Journal: record tokens and cost on `PROMPT_END`

Completed: 2026-12-12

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

## Security: `jaiph init` must not write through symlinks or take SKILL.md text from the checkout

Completed: 2026-12-14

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

## `jaiph serve` accepts its static token in a configurable header

Completed: 2026-12-14

Context: jaiph-factory runs `jaiph serve` inside hosted sandboxes (Temps). Temps' public preview proxy removes the `Authorization` header before the request reaches the sandbox, so the static `JAIPH_SERVE_TOKEN` cannot arrive as `Authorization: Bearer`. jaiph-factory currently works around this with a small auth proxy in its worker image that takes `X-Jaiph-Token` and re-adds `Authorization`. This task removes the need for that proxy.

### Required behavior

- A new setting `JAIPH_SERVE_TOKEN_HEADER` (env) and `--token-header <name>` (flag) names one extra request header that carries the static token as its whole value (no `Bearer ` prefix). Default: unset, which keeps today's behavior exactly.
- When set, a request authenticates if either `Authorization: Bearer <token>` or that header holds the token. The comparison is constant-time, as for Authorization today (`ctx.auth.authenticate` in src/cli/serve/routes.ts).
- It applies to the static-token mode only. With OIDC, or with no token configured, setting it is a startup error with one clear sentence.
- The header name must be a valid HTTP token and must not be `authorization`, `cookie`, or `host`; otherwise startup fails with one sentence.
- The header value is never logged, and the header is not passed on to runs or exposed in run metadata.
- Applies to every authenticated route, including MCP and health/usage routes that need auth today.
- Docs: the serve reference and its --help list the flag and env, and say why it exists (proxies that strip Authorization).

### Acceptance criteria

- Tests: token in the custom header accepted; wrong token in it refused with 401; Authorization still works when the header is set; header ignored when unset; startup errors for OIDC mode, missing token, and a forbidden or invalid name; the value never appears in logs.

## Resolve record field paths in def-level config, and refuse unresolved config references

Completed: 2026-12-14

A def-level `config` block that interpolates a field of a record-typed parameter silently resolves to an empty string, so the prompt runs on the backend's default model with no error. Programs that choose their agent at run time (Jaiph Factory picks `{backend, model}` per stage from usage readings) get the wrong model and cannot tell.

### Current behavior

```jaiph
type Agent = { backend: "claude" | "cursor" | "codex", model: string }

def on(who: Agent) {
  config {
    agent.backend = "${who.backend}"
    agent.model = "${who.model}"
  }
  const said = prompt "say hi"
  return said
}

export def main() {
  return on({ backend: "claude", model: "opus" })
}
```

`jaiph compile` accepts this. At run time the `PROMPT_START` event has `model: null, model_reason: "backend-default"`, and `claude` is spawned without `--model`. The same def written with two plain string parameters (`def on(backend, model)` with `"${backend}"` / `"${model}"`) passes `--model opus` (`model_reason: "explicit"`).

Cause: config-time interpolation (`interpolateDefMetadata` / `interpolateStringField` in `src/config.ts`, called from `src/runtime/kernel/node-workflow-runtime.ts` around the `agent.model` layering) calls `interpolate` without the `recordPath` resolver, so `${who.model}` is looked up in `vars`, finds nothing, and becomes `""`. `agent.backend` goes through the same path.

### Required behavior

- In a def-level `config` block, `${p}` and `${p.a.b}` where `p` is a typed parameter of that def resolve exactly as they do in an orchestration string: a record field path yields the field's canonical text, a scalar or enum parameter yields its value. This applies to every interpolated config key (`agent.model`, `agent.backend`, `agent.command`, `agent.claude_flags`, `agent.cursor_flags`, `agent.trusted_workspace`, `run.logs_dir`, `module.*`).
- An optional field or optional parameter used in a config value needs `?? <default>`, as everywhere else (`E_VALIDATE` otherwise).
- A config reference that cannot resolve is a compile error, not `""`: an unknown name, a field that is not in the parameter's type, or a field path on an untyped (string) parameter is `E_VALIDATE` at the reference's line and column. A module-level config block keeps its current scope (module `const`s and environment variables).
- An interpolated `agent.backend` that resolves at run time to something other than `claude`, `cursor` or `codex` fails the def before its first step, naming the value, instead of falling back.

### Acceptance

- A runtime test runs the program above with a stub `claude` on `PATH` and asserts the stub received `--model opus` and that `PROMPT_START` has `model: "opus"`, `model_reason: "explicit"`. The test fails on 0.17.0.
- Tests cover `${who.backend}` on `agent.backend`, a nested path (`${p.agent.model}`), an enum parameter, and an optional field with `??`.
- Compile tests: `${who.nope}` (unknown field), `${missing}` (unknown name), `${s.x}` on an untyped parameter, and a bare optional field each give `E_VALIDATE` at the reference.
- A test that a resolved backend of `"gpt"` fails the def before its first step with a message naming the value.
- docs/configuration.md (interpolation scope table) says typed parameters and their field paths are available in def-level config, and that an unresolved reference is a compile error.

## Compare boolean values with true and false in conditions

Completed: 2026-12-14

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

## Allow typed record and array literals in module-level const

Completed: 2026-12-14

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

## Return parameter and result schemas from GET /defs

Completed: 2026-12-14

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

## Typed values in test steps: record arguments, field reads and canonical captures

Completed: 2026-12-14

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

## Remove jaiph usage and GET /usage from Jaiph

Completed: 2026-12-14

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

## Add usage.jh to the jaiphlang stdlib

Completed: 2026-12-15

Reading how much of an agent credential's plan is left belongs in a workflow, beside `git.jh` and `claude.jh` in the stdlib (`.jaiph/libs/jaiphlang/`), not in the core. A program that gates work on usage calls `usage.usage("claude")` and branches on the typed result.

### Current behavior

The stdlib has no usage reader. 0.17.0 has one in the core (`jaiph usage`, `GET /usage`), which the task "Remove jaiph usage and GET /usage from Jaiph" removes. Jaiph Factory has its own typed reader with the same types: `flows/lib/usage.jh`, `flows/lib/usage_types.jh` and the tests `flows/lib/usage.test.jh` on the local, unpushed `jaiph-0.17` branch of `../jaiph-factory` (`git -C ../jaiph-factory show jaiph-0.17:flows/lib/usage.jh`). Start from it: its Claude text parsing (session, week, per-model weeks, dated / time-only / weekday reset times) is tested; it reads Cursor and Claude only and has no Codex reading.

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
- The types live in a scripts-free `usage_types.jh` beside it, and `usage.jh` returns `types.Usage`. `jaiph run` asks for every `use` key of every script in the import graph, so a program that only needs the types (to declare a parameter) must not have to grant the reader's credentials. The factory hit this: its stages import its agent policy, which needs the types only.
- A stand-in command for tests: `JAIPH_USAGE_CLAUDE_CMD` / `JAIPH_USAGE_CURSOR_CMD`, when granted, replace the `claude -p "/usage"` and `cursor-agent models` commands.

### Acceptance

- `usage.test.jh` beside it covers, with stand-in commands: a full Claude `/usage` text (session, week, two per-model lines, dated and time-only resets), a text with no session line (`logged_in: false` with the first lines in `error`), a timeout, a failing command, Cursor logged in and out, and Codex without a key. Each test checks the typed fields.
- The stdlib's README or the docs page that lists stdlib modules names `usage.jh` and its result.

## Keep the record type of a match whose arms produce records

Completed: 2026-12-15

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

## Accept a negative number literal as a `??` default

Completed: 2026-12-15

Context: the factory's `flows/lib/usage.test.jh` (jaiph-factory branch `jaiph-0.17`) reads optional number fields in a test step.

### Problem

`const session = out.quota.session ?? -1` is `E_PARSE unexpected character "-"` (seen in a `*.test.jh` test step on v0.17.0, 2155cb97). The language docs list `-1` as a number operand in conditions, and a "missing" sentinel for a number that can be 0 is naturally negative. The factory now uses `?? 999` instead.

### Required behavior

- A `??` default, a parameter default and a test-step `const` accept a negative number literal (`-1`, `-0.5`) wherever they accept a number literal, in def bodies and in test steps alike.

### Acceptance criteria

- Parser and runtime tests: `const n = r.count ?? -1` binds `-1` when `count` is absent, in a def and in a test step; `def f(n: number = -1)` works.
- `jaiph format` round-trips the form.

## Keep a boolean or number field's type when a record literal copies it

Completed: 2026-12-15

Context: the factory's capacity def built its typed answer as `{ ok: choice.ok, why: choice.why, tiers: choice.tiers, readings: usages }` (jaiph-factory branch `jaiph-0.17`, `flows/host/capacity.jh`). The control plane reads `ok === true`, so the gate held all agent work. The factory now merges the record in a script instead.

### Problem

On v0.17.0 (2155cb97), a record literal whose field value is a field path of a `boolean` or `number` field stores the field's text, and the def's declared return type does not catch it:

```jh
type C = { ok: boolean, n: number, why: string }
script mk = python3'''
  print('{"ok": true, "n": 3, "why": "x"}')
'''
returns C
def copy(): C {
  const c = mk()
  return { ok: c.ok, n: c.n, why: c.why }
}
```

`copy()` returns `{"ok":"true","n":"3","why":"x"}`. A list comprehension does the same: `def f(xs: [R]): [number] { return [r.n for r in xs] }` with `R = { n: number }` returns `["1","2"]` for `[{ n: 1 }, { n: 2 }]`, and the declared `[number]` does not catch it. The literal `{ ok: true, n: 3, why: "x" }` and the script's own result are correct. Record and array fields copied the same way (`tiers: choice.tiers`) keep their JSON.

### Required behavior

- A field path in a record or array literal keeps its static type: a `boolean` field is a JSON boolean, a `number` field a JSON number, and optional paths with `??` likewise.
- A value that does not match a def's declared return type fails the def, as the docs say it does for any typed return, instead of passing a string where the type says `boolean` or `number`.

### Acceptance criteria

- Runtime tests: the example above returns `{"ok":true,"n":3,"why":"x"}`, and the comprehension `[r.n for r in xs]` above returns `[1,2]`; the same holds inside a comprehension (`[{ ok: x.ok } for x in xs]`), for nested literals and for `??` defaults.
- A test that a def declared `: C` whose body returns a string where `C` has a boolean fails with the field named.

## Let a script declare a list result

Completed: 2026-12-15

Context: the factory's integrate stage now takes its batch as `ids: [string]`, `patches: [string]` and `plans: [string]` (jaiph-factory branch `jaiph-0.17`, `flows/integrate.jh`). Its tests wanted small scripts that build those lists, and could not type them, so they use list literals instead.

### Problem

On v0.17.0 (2155cb97), a script's `returns` takes only a record:

- `returns [string]` is `E_PARSE returns must be a quoted schema or a type name`.
- `returns "[string]"` is `E_PARSE a returns schema must be a record like { field: type, … }`.
- `type Names = [string]` then `returns Names` is `E_VALIDATE returns type "Names" must be a record`.
- `returns [R]` for a record type `R` is refused the same way.

A def can return `[string]` and `[R]`, and a script's stdout is already parsed as one JSON value, so a list result is a missing form, not a new idea.

### Required behavior

- `script … returns [T]` works for `T` a primitive (`string`, `number`, `boolean`), an enum, or a record type, and through a named list type (`type Names = [string]`).
- The script's trimmed stdout must be one JSON array whose items match `T`. A mismatch fails the call with the same message style as a record mismatch, naming the item index.
- A `mock script` of such a script is checked against the list type, as record mocks are today.

### Acceptance criteria

- Parser tests: each of the four forms above parses. A runtime test shows that `returns [string]` with stdout `["a","b"]` binds a list of length 2.
- Runtime tests: stdout `["a", 1]` for `returns [string]` fails, naming `[1]`. Stdout `{"a":1}` for `returns [R]` fails.
- A test step and a def can pass the result straight to a `[T]` parameter.

## Let a one-line script declare `returns`

Completed: 2026-12-15

Context: found while typing the factory's workflows on v0.17.0 (2155cb97).

### Problem

```jh
type R = { tag: string }
script mk = 'printf "%s" "{\"tag\":\"x\"}"'
returns R
```

This fails with `E_PARSE unsupported top-level statement: returns R`. The same body in a `'''` block followed by `returns R` works. The docs present one-line and block scripts as two spellings of one thing.

### Required behavior

- `returns T` after a one-line script (`script name = '…'` and the `python3'…'`-style forms) is parsed and enforced exactly like after a block script.

### Acceptance criteria

- Parser test: the example above parses. Runtime test: `mk()` binds a record whose `.tag` is `x`.
- Runtime test: a one-line script declared `returns R` that prints non-JSON fails with the same message as the block form.
- `jaiph format` keeps the form.

## Say why a test step's script call failed

Completed: 2026-12-15

Context: found while probing typed test steps on v0.17.0 (2155cb97).

### Problem

A test step that calls a script declared in the same test file fails with only `✗ def exited with status 1`:

```jh
script mk = 'printf hi'
test "t" {
  const r = mk()
  expect_equal r "hi"
}
```

The same call through a def (`def g() { return mk() }` and then `const r = g()`) passes. `docs/testing.md` says that a test step takes the same arguments as a call in a def body. It does not say that a test step cannot call a script. Typed scripts (`returns R`) fail the same way, with nothing that names the cause.

### Required behavior

Choose one of these, and say which one in `docs/testing.md`:

- A test step can call a script, with the same argument checks and typed result as a call in a def body.
- Or the compiler refuses the call before the test runs, with an error that names the script and says to call it through a def or a `mock script`.

Either way, the test must never fail with only "def exited with status 1" and no reason.

### Acceptance criteria

- A test covers the example above, with a plain script and with a `returns R` script, and checks the chosen behavior.
- When a step fails at run time, the failure output includes the step's stderr or error message.

## Let an optional enum's `??` default be any text in an interpolation

Completed: 2026-12-15

Context: the factory types `effort` as `"low" | "medium" | "high" | ""` and `tier` as `"deep" | "quick"` (jaiph-factory branch `jaiph-0.17`, `flows/lib/agents.jh`). Logging an optional enum parameter is common.

### Problem

On v0.17.0 (2155cb97):

```jh
type E = "a" | "b"
def f(e: E?) {
  log "e is ${e ?? ""}"
  return "${e ?? "none"}"
}
```

Both lines fail with `E_VALIDATE default for "e": "" is not one of "a" | "b"`, and with `"none"` for the second line. Inside `${…}` the result is text, so any string default is safe there. The check is right for `const x: E = e ?? "c"` and for an argument passed to an `E` parameter. It is wrong when the value only becomes part of a string.

### Required behavior

- In a string interpolation, `${e ?? "text"}` accepts any string default for an optional enum (and any default for other optional types whose value is printed).
- Where the result keeps the enum type (a `const` used as `E`, an argument to an `E` parameter, a record field of type `E`), a default outside the enum is still `E_VALIDATE`.

### Acceptance criteria

- Compiler tests: the example above compiles. `f()` returns `none`, and the log shows `e is `.
- Compiler test: `g(e ?? "c")` where `g(x: E)` is still `E_VALIDATE` and names `"c"`.

## Store number and boolean values with their type instead of converting text

Completed: 2026-12-16

The runtime stores every scalar as text in `Scope.vars` (`Map<string, string>`), so a `number` or `boolean` value loses its type when it is bound to a name. Code that needs the JSON type converts the text back afterwards, at several separate sites, each covering only some cases. Store the typed value at bind time and remove the conversions.

### Current behavior

Where typed scalars become text:

- `bindCheckedParam` in `src/runtime/kernel/schema.ts` binds a `number` / `boolean` parameter as `scope.vars.set(name, canonicalText(value))`.
- `bindIterVar` in `src/runtime/kernel/node-workflow-runtime.ts` binds a `for` loop's scalar element the same way.
- The comprehension and `fold` element binding (`bindCapture(…, canonicalText(element))` in the same file) does too.

Where the text is converted back, each with its own rule:

- `textScalarsToJson` in `src/runtime/kernel/runtime-mock.ts`. `checkDefReturn` uses it only when a def declares a return type, and it converts only the exact canonical text (`"3"`, `"true"`).
- `typedCoalesceScalar` in `src/runtime/kernel/build-literal.ts` handles `x ?? <number/boolean literal>`.
- The record-leaf case in `buildFieldValue` (same file) handles `{ n: r.n }`.

The result is that a copied value's JSON type depends on the path it took:

```jaiph
def show(n: number, ok: boolean, nums: [number]) {
  const y = { n: n, ok: ok }
  log "${y}"                 # {"n":"3","ok":"true"}  — text, not 3 / true
  const z = [v for v in nums]
  log "${z}"                 # ["1","2"]  — text, though nums is [1,2]
}
```

The same literal inside a def that declares a return type comes out as `{"n":3,"ok":true}`, because `checkDefReturn` converts it.

### Required behavior

- A name bound to a `number` or `boolean` value keeps that JSON type in the scope: a parameter, a `for` / comprehension / `fold` element, and a `const` bound from a typed scalar (`const m = n`, `const b = r.ok`). Pick the representation: an out-of-band typed-scalar map next to `vars` / `records` / `absent`, or widening the stored value type. Copy it everywhere the scope is cloned (`blockChildScope` and the other places that clone `records` and `absent`).
- Every read that wants text gets the same text as today: interpolation (`${n}`), script and shell arguments, env exports, `if` / `match` subjects, numeric comparisons, index names (`xs[i]`), and `jaiph test` reads. `canonicalText` of the value is the text.
- A record or array literal, a comprehension, a `send` payload, and a def return all copy the typed value: `{ n: n, ok: ok }` is `{"n":3,"ok":true}` and `[v for v in nums]` is `[1,2]`, with or without a declared return type.
- Remove the conversions this makes redundant: `textScalarsToJson` and its use in `checkDefReturn` (keep the `checkValue` check itself), the text branch of `typedCoalesceScalar`, and anything else that rebuilds a scalar's type by parsing its text. A string that only looks like a number (a `string` parameter holding `"3"`) must stay a string.
- No change for `string` values, records, arrays, handles or absent optionals.

### Acceptance

- Runtime tests (extend `src/runtime/kernel/node-workflow-runtime.literal-scalar-type.test.ts`):
  - the example above logs `{"n":3,"ok":true}` and `[1,2]` in an untyped def;
  - `{ n: count ?? 0 }` on a `count: number?` parameter is a number both when passed and when left off;
  - a `string` parameter holding `"3"` copies as `"3"`;
  - a typed def returning a string where its type says `boolean` still fails, naming the field.
- Interpolation, script arguments, `if n > 2`, and `xs[i]` with `i: number` behave exactly as before; the existing tests for each must pass unchanged.
- `grep -rn "textScalarsToJson" src` is empty.
- An Unreleased CHANGELOG entry says that a `number` / `boolean` parameter or loop variable copied by name now keeps its JSON type in an untyped def (0.17.0 copied it as text). Do not edit the released 0.17.0 notes.

## Keep number and boolean types on every path into and out of a def

Completed: 2026-12-16

A `number` or `boolean` value must keep its JSON type wherever it flows, not only in the common cases. Check each source and sink below against the current runtime. Fix every pair that turns the value into text, or that gives a different JSON type depending on the path it took.

### Background

The runtime has stored scalars as text in `Scope.vars` (`Map<string, string>`) and converted them back at a few sites: `textScalarsToJson` / `checkDefReturn` in `src/runtime/kernel/runtime-mock.ts`, and `typedCoalesceScalar` / `buildFieldValue` in `src/runtime/kernel/build-literal.ts`. A queued task, "Store number and boolean values with their type instead of converting text", moves the main bind sites (parameters, `for` / comprehension / `fold` elements) to store the typed value. Find out what the code does now before changing anything; that task may or may not have landed.

### Sources to check

- A typed parameter (`n: number`, `ok: boolean`, optional `n: number?`), bound by `jaiph run`, `jaiph serve`, `jaiph mcp`, a def-to-def call, and a `*.test.jh` step.
- A `const` bound from a def call whose return type is a scalar or holds one, from a typed script (`returns`), from a typed prompt field, from a `match` whose arms produce numbers or booleans, and from `x ?? <default>`.
- An `async` call result, once it is forced (`resolveHandleVar` in `src/runtime/kernel/node-workflow-runtime.ts` writes it into `vars`).
- A channel message payload received by a typed route, and a `mock def` / `mock script` result in `*.test.jh`.
- Number and boolean literals in source (`const n: number = 3`, `= -1`, `= true`).

### Sinks to check

- Record and array literals, comprehensions, and `fold` accumulators.
- `send` to a typed channel.
- A def `return` in a def with and without a declared return type: `return_value.txt`, the run summary, and `serve` / MCP structured output.
- `jaiph test` reads and `expect_equal` against canonical JSON.
- Passing the value on to a typed parameter of another def.

### Required behavior

- For every source/sink pair above, a `number` stays a JSON number and a `boolean` stays a JSON boolean. The result must not depend on whether the def declares a return type, whether an optional was passed, or whether the call was `async`.
- Text sinks (interpolation, script arguments, env, logs) keep printing the same text as today.
- A `string` that holds `"3"` or `"true"` stays a string on every path.

### Acceptance

- A table-driven runtime test (for example `src/runtime/kernel/node-workflow-runtime.scalar-paths.test.ts`) covers each source × sink pair listed above, or names why a pair cannot occur. Each case fails if the value arrives as text.
- An e2e test runs one program through `jaiph run` and through `jaiph serve` (or `jaiph mcp`) and checks that the returned JSON has numbers and booleans, not strings.
- Each gap found and fixed gets an Unreleased CHANGELOG entry. Do not edit released versions' notes.

## Remove leftover text-to-type guessing for number and boolean values

Completed: 2026-12-16

Delete the remaining runtime code that works out whether a value is a number or boolean by looking at its text. Make the docs describe how scalar values are actually stored.

### Background

The runtime used to store `number` and `boolean` values as text and guess their type back from the text. Two queued tasks address this: "Store number and boolean values with their type instead of converting text", and "Keep number and boolean types on every path into and out of a def". Look at the current code first, because either task may or may not have landed. Known guessing sites, as of 0.17.0:

- `textScalarsToJson` in `src/runtime/kernel/runtime-mock.ts`, used by `checkDefReturn`.
- The text branch of `typedCoalesceScalar` in `src/runtime/kernel/build-literal.ts` (`String(Number(text)) === text`, `text === "true"`).
- The record-leaf special case in `buildFieldValue` in the same file.
- `node-workflow-runtime.ts` around the bare-name classification (`bare === "true" || bare === "false" || /^-?[0-9]/.test(bare)`). Check whether it is a source-literal check, which is fine, or a runtime guess about a value.

### Required behavior

- No runtime code decides that a value is a number or boolean by parsing its text. The type comes from the binding, or from the declared type at a boundary where text enters: a typed script's stdout, a prompt answer, or a `jaiph run` argument. Parsing at those boundaries is correct and stays.
- If a guessing site cannot be removed yet because some source still stores text, the fix for that source belongs in this task. Do not keep the guess.
- `docs/spec-typed-records.md` and `docs/language.md` say that a `number` / `boolean` value keeps its type when bound to a name and when copied, and where text becomes typed. Any doc text saying such values are text inside the program is fixed.
- The eslint `max-lines` caps in `eslint.config.mjs` for files this shrinks are lowered to the new measured values. The ratchet test requires exact values.

### Acceptance

- `grep -rnE 'String\(Number\(|=== "true"' src/runtime` finds only boundary parsing (typed script output, prompt answers, entry arguments), each with a comment saying it is a boundary.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass. Delete existing tests that only covered the removed conversion helpers; keep and extend the behavior tests.
- An Unreleased CHANGELOG entry, plus the doc changes above.

## Review and fix the typed number and boolean value work

Completed: 2026-12-16

Review the code changes that made `number` and `boolean` values keep their JSON type in the runtime, then fix what the review finds. Up to three earlier queue tasks did this work:

- "Store number and boolean values with their type instead of converting text"
- "Keep number and boolean types on every path into and out of a def"
- "Remove leftover text-to-type guessing for number and boolean values"

Some of them may not have landed. Review whatever did.

### Finding the changes

- Use `git log --oneline` on the current branch. Pick the commits whose messages or CHANGELOG Unreleased entries cover typed number / boolean values, scalar types, `textScalarsToJson`, `typedCoalesceScalar`, or scope binding of scalars.
- Review the combined diff from the commit before the first of them to `HEAD`, limited to those commits' files.
- If none of the three tasks has landed, write that in the PO notes and complete the task with no code change.

### What to check

- **Correctness:**
  - A `number` / `boolean` keeps its JSON type in record and array literals, comprehensions, `fold`, `send`, and def returns (typed and untyped), and through `jaiph run`, `jaiph serve`, `jaiph mcp`, and `jaiph test`.
  - A `string` holding `"3"` or `"true"` stays a string.
  - Text sinks print exactly what they printed before: interpolation, script arguments, env exports, logs, `if` / `match` subjects, numeric comparisons, and `xs[i]` index names.
- **Scope copies:** every place a scope is cloned or a child scope is created carries the typed values, including async branches, `catch` / `recover` bindings, nested defs, and test mocks. A name bound in one form (text, typed scalar, record, handle, absent) is not left stale in another.
- **Unchecked runs:** a `--raw` run (no validation) must not crash or change types.
- **Leftover guessing:** no runtime code decides that a value is a number or boolean by parsing its text, except at the boundaries where text enters (typed script output, prompt answers, entry arguments).
- **Tests:** each behavior change has a test that fails without it. No test was weakened or deleted to make the suite pass, except tests of helpers that no longer exist.
- **Efficiency:** no new full copies or serializations of values on every step or def return.
- **Docs and CHANGELOG:**
  - The docs (`docs/spec-typed-records.md`, `docs/language.md`) match the behavior.
  - The Unreleased CHANGELOG entries are accurate.
  - The released 0.17.0 notes are unchanged.

### Required behavior

- Fix every confirmed finding in this task.
- A finding that is not worth fixing, or is out of scope, goes in the PO notes with the reason.

### Acceptance

- The PO notes list each finding, whether it was fixed, and the test that covers the fix.
- Every fix has a test that fails without it.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.

## Let conditions call defs and scripts and combine with &&, || and parentheses

Completed: 2026-12-16

An `if` condition, and a comprehension's `if` filter (which uses the same grammar), can only compare one name or field path with a literal. A condition cannot call a def or script, and cannot combine comparisons, so a program has to nest `if`s or compute a helper field first. Add calls as comparison subjects, `&&` / `||`, `!` on a group, and parentheses.

### Current behavior

The grammar is `<subject> <op> <operand>`. The subject is a bare name or a field path (with `.length`, `[i]`, `.join(sep)`, `?? <default>`). The operators are `==`, `!=`, `=~`, `!~`, `<`, `<=`, `>`, `>=`. The shared reader is `readPathHops` / `readCondOperand` / `checkOperandCompat` in `src/parse/if-condition.ts`, used by `if` / `else if` in `src/parse/stmt-control.ts` and by the comprehension filter in `src/parse/comprehension.ts`. The rules are documented in `docs/language.md` under "`if` — conditional guard" and "Comprehensions".

- `if is_src(f) == true {` is `E_PARSE`.
- `if a == "x" && b == "y" {` is `E_PARSE`.
- `[f.path for f in r.files if is_src(f) == true]` is `E_PARSE`.

### Required behavior

- **Call subjects.** A comparison's subject may be a call to a def or a script (local, imported `alias.name`, or nested), with the same argument rules as a call statement. The call's static return type decides which operators apply, exactly as for a field of that type:
  - `boolean`: `== true` / `== false` / `!=`
  - `number`: numeric operators
  - `string` or enum: string and regex operators, with enum literals checked
  - a record or array: `E_VALIDATE` (compare a field, as today)
  
  An untyped call is a string. A call whose return type is optional (`T?`) needs `?? <default>`, as a field does. A call can also be on the right side of a numeric operator (`if r.n < limit(x)`).
- **No bare booleans.** A condition is always a comparison. `if r.ok {` and `if is_src(f) {` stay errors whose message suggests `== true`. Booleans are compared explicitly.
- **`&&` and `||`.** Combine comparisons. `&&` binds tighter than `||`. Evaluation is left to right and short-circuits: the right side, and any call in it, does not run when the left side decides the result.
- **Parentheses** group sub-conditions to any depth: `if (a == "x" || b == "y") && c(z) == true {`.
- **`!` negates a parenthesized group only:** `if !(a == "x" || b == "y") {`. `!` before a bare comparison (`!a == "x"`) is `E_PARSE` with a hint to add parentheses. `!=` is unchanged.
- **Where it applies.** The same grammar works for `if`, `else if`, and a comprehension filter. In a filter, the loop variable is in scope for every part.
- **Run tree.** A call in a condition runs as a step and appears in the run tree under the `if`, or under the element's `[i]` node in a comprehension, with its real name (`script is_src`, `def ready`). A failing call fails the `if` or the element the way a failing call statement does. A call skipped by short-circuit leaves no node.
- **Async handles.** These are resolved before the comparison, as today.
- **Tooling.** `jaiph format` round-trips every new form (spacing: one space around `&&` / `||`, none inside parentheses). The tree-sitter grammar and the VS Code / Zed highlighting accept the new forms.

### Acceptance

- Parser and validator tests for each rule above:
  - a call subject of each return type, with valid and invalid operators;
  - precedence (`a || b && c` groups as `a || (b && c)`);
  - parentheses, `!(…)`, and `!` without parentheses;
  - a bare boolean, with the `== true` hint;
  - an optional return needing `??`;
  - `&&` in a comprehension filter, using the loop variable.
- Runtime tests:
  - short-circuit: a script with a side effect, on the right of `&&` after a false left side, never runs, and the same for `||` after a true left side;
  - a failing call in a condition fails the step;
  - a comprehension filter calling a typed def keeps the right elements and shows one node per call.
- `jaiph format` round-trip tests for the new forms.
- docs/language.md: the `if` and comprehension sections describe the grammar, precedence, short-circuiting, and the explicit-boolean rule. docs/grammar.md is updated if it lists the condition grammar.
- An Unreleased CHANGELOG entry.

## Review and fix calls, &&, || and parentheses in conditions

Completed: 2026-12-16

Review the change that let `if` conditions and comprehension filters call defs and scripts and combine comparisons with `&&`, `||`, `!( … )`, and parentheses (queue task "Let conditions call defs and scripts and combine with &&, || and parentheses"), then fix what the review finds. If that task has not landed, say so in the PO notes and complete this one with no code change.

### Finding the change

Use `git log --oneline` on the current branch. Pick the commits whose messages or CHANGELOG Unreleased entries cover conditions, `&&` / `||`, or calls in `if` / comprehension filters, and review their combined diff.

### What to check

- **Grammar:**
  - Precedence (`!` group, then `&&`, then `||`) and grouping to any depth.
  - `&&` / `||` / `!` / `(` inside string literals, regex operands (`/a|b/`, `/(x)/`) and `${…}` are not mistaken for operators.
  - A regex operand containing `||` or `)` still parses.
  - Errors point at the right column.
- **Explicit booleans:** a bare boolean (`if r.ok {`, `if f(x) {`) is still an error with the `== true` hint, everywhere conditions appear.
- **Types:**
  - A call's return type decides the operators.
  - Untyped calls are strings.
  - Optional returns need `??`.
  - Record and array returns are refused.
  - Enum literals are checked against a call's enum return.
- **Short-circuit:** the right side never runs when the left decides the result, including inside parentheses and in comprehension filters, under both sequential and `async` comprehensions.
- **Run tree and journal:**
  - Condition calls appear once each, under the right parent, with real names.
  - Skipped calls leave no node.
  - `run_summary.jsonl`, OTEL spans and serve run trees agree.
- **Failures:** a failing condition call fails the step with the call's reason. `catch` / `recover` behave as for a call statement where they are allowed.
- **Formatter:** `jaiph format` is idempotent on every new form and never changes meaning (a regex or string containing `&&` included).
- **Editor grammars:** tree-sitter parses the new forms without ERROR nodes, and the highlighting tests pass.
- **Docs and CHANGELOG** match the behavior. The released notes are unchanged.

### Required behavior

Fix every confirmed finding in this task. A finding left unfixed goes in the PO notes with the reason.

### Acceptance

- The PO notes list each finding, whether it was fixed, and the covering test.
- Every fix has a test that fails without it.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.

## Add s.lines() and s.split(sep) to turn a string into a list

Completed: 2026-12-16

A program that gets text from a command (a list of file names, one per line) cannot turn it into a list. In 0.17.0, `for` stopped splitting a string into lines on its own, so today the only way is a script that prints JSON. Add explicit `.lines()` and `.split(sep)` on strings. They are the inverse of the existing `xs.join(sep)`.

### Current behavior

- `xs.join(sep)` joins an array of scalars into a `string` wherever a field path works: `${…}`, `const`, `if` / `match` subjects, call arguments, literal fields, `return`, `send`. See "Join" in docs/language.md, the field-path grammar in `src/field-path.ts`, and the validation in `src/type-world.ts` / `src/transpile/`.
- There is no way to go from a `string` to `[string]` except a script with `returns [string]`.
- `.lines` and `.split` on a string are `E_VALIDATE`, or parse as field access.

### Required behavior

- **`s.lines()`** on a `string` gives `[string]`:
  - It splits on `\n`, and a `\r\n` line ending counts as one.
  - One trailing newline does not add an empty last element: `"a\nb\n".lines()` is `["a","b"]`.
  - `"".lines()` is `[]`.
  - Interior empty lines are kept: `"a\n\nb"` gives `["a","","b"]`.
- **`s.split(sep)`** on a `string` gives `[string]`:
  - `sep` takes the same forms as `.join`'s separator: a double-quoted literal with ordinary escapes, or a `string`-typed name.
  - Every separator splits, empty pieces included: `"a,,b".split(",")` is `["a","","b"]`, `"".split(",")` is `[""]`.
  - An empty separator is `E_VALIDATE` for a literal, and fails at run time for a name.
- **Where they work:** everywhere `.join` works, and wherever an array source is accepted: `for x in s.lines() {`, comprehensions (`[l for l in out.lines() if l != ""]`), `fold`, `.length`, indexing (`s.lines()[0] ?? ""`), and chaining with `.join` (`s.lines().join(", ")`).
- **Typing:**
  - On an optional `string?` the result is `[string]?` and needs `?? []`, like `.join` on an optional.
  - On a non-string (a record, an array, a number) it is `E_VALIDATE`. The message names the type and, for an array, suggests `.join`.
  - A field actually named `lines` or `split` stays ordinary field access when there is no `()`.
- **Text, not JSON:** the source text is split as is. It is never parsed as JSON.
- **Tooling:** `jaiph format` round-trips the new forms, and the editor grammars highlight them.

### Acceptance

- Validator tests:
  - each place listed above accepts the forms;
  - a non-string receiver and an optional receiver without `??` are refused, with the messages described;
  - a field named `lines` without `()` stays field access.
- Runtime tests:
  - the exact split results above, including `\r\n`, a trailing newline, an empty string, interior empty lines, and an empty separator by name;
  - `for` over a script's output `.lines()`;
  - a comprehension filter dropping empty lines.
- docs/language.md: a "Lines and split" row next to "Join", and the `for` section shows `for l in out.lines()` as the way to loop over lines. CHANGELOG: an Unreleased entry.

## Review and fix s.lines() and s.split(sep)

Completed: 2026-12-16

Review the change that added `s.lines()` and `s.split(sep)` on strings (queue task "Add s.lines() and s.split(sep) to turn a string into a list"), then fix what the review finds. If that task has not landed, say so in the PO notes and complete this one with no code change.

### Finding the change

Use `git log --oneline` on the current branch. Pick the commits whose messages or CHANGELOG Unreleased entries cover `.lines()` / `.split(` and review their combined diff.

### What to check

- **Split results:**
  - `\n` and `\r\n`, and a lone `\r`, which is not a line ending and is kept;
  - one trailing newline dropped but not two (`"a\n\n".lines()` is `["a",""]`);
  - an empty string;
  - unicode text;
  - a very large string, with no quadratic work;
  - `split` with a multi-character separator, a separator at the start or end, and a regex-special separator (`.`, `|`), which must be treated literally.
- **Typing:**
  - an optional receiver;
  - non-string receivers;
  - chaining (`.lines().length`, `.lines()[0]`, `.lines().join(…)`);
  - use inside `${…}`, `if` / `match` subjects, comprehension sources and filters, `fold`, call arguments, and `send`;
  - a field named `lines` / `split` without `()`.
- **Interpolation:** a quoted separator inside `${…}` does not end the string, and `${s.lines()}` prints canonical JSON.
- **Runtime:** the result is a real array in literals, def returns and `serve` / MCP output, and never the JSON text of one.
- **Formatter and editor grammars:** idempotent round-trips, and no tree-sitter ERROR nodes.
- **Docs and CHANGELOG** match the behavior. The released notes are unchanged.

### Required behavior

Fix every confirmed finding in this task. A finding left unfixed goes in the PO notes with the reason.

### Acceptance

- The PO notes list each finding, whether it was fixed, and the covering test.
- Every fix has a test that fails without it.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.

## Parse every type annotation into one TypeExpr AST from the main token stream

Completed: 2026-12-16

Types are half parsed and half carried as text. Make every place a type is written parse into one `TypeExpr` tree at parse time, from the main lexer's tokens, with one way to mark optionality and one printer. Breaking syntax changes are allowed.

### Current behavior

- **A second lexer on text slices.** `src/prompt-schema.ts` has its own tokenizer, and `parseTypeExpr` / `parseDefReturnType` take a raw string. The parser cuts the type text out of the source line and hands it over:
  - `src/parse/env.ts`: `raw.slice(eqTok.col, annTok.col - 1)`
  - `src/parse/def-header.ts`: `ann.typeText`
  - also `channels.ts`, `const-literal.ts`, `type-decl.ts`, `fold.ts`, `param-default.ts`
  
  Error columns inside a type are therefore approximate, and the two lexers can disagree.
- **`returns` stays text in the AST.** `ScriptDef`, `ScriptImportDef`, `PromptDef` and the prompt `Expr` (`src/types.ts`) store `returns?: string` (the quoted schema, or the unquoted `[T]` list text) next to a separate `returnsRef?: TypeRef`. That text is parsed again in:
  - the validator: `parseReturnsSchema` / `schemaFieldNames` in `src/transpile/validate-types.ts` and `validate-step-helpers.ts`;
  - the type world: `parseScriptReturnsSchema` in `src/type-world.ts`;
  - the runtime: `parseReturnsSchema` in `src/runtime/kernel/schema.ts`.
  
  The formatter tells the forms apart with `returns.trim().startsWith("[")` (`src/format/emit-shared.ts`). Several comments still call it a "flat returns schema".
- **Three spellings for `returns`.** A quoted string `returns "{ status: \"approve\" | \"reject\" }"` (enum quotes escaped), an unquoted list `returns [T]` (scripts only), and an unquoted type name. An inline record cannot be written unquoted, though `type R = { … }` and `def f(): { … }` take it unquoted.
- **Optionality is a side flag at each site.** `TypeExpr` has no optional node. Optionality lives in `TypeField.optional`, `Def.paramOptional`, `Def.returnTypeOptional`, `accTypeOptional` on `fold`, and the bare-position check in `parseTypeExpr`, each handled separately.
- **Uppercase heuristic.** A type name and a scalar are told apart by `isTypeName = /^[A-Z]/`.

### Required behavior

- **Parse from the main token stream.** Every type position parses its type from the main lexer's tokens, through one recursive-descent type parser, into `TypeExpr`. That covers `type` declarations, def parameters and return types, named-prompt parameters, `const` annotations, `fold` accumulators, channel payloads, and every `returns`. Errors point at the exact token. Delete the second tokenizer in `prompt-schema.ts` and the slicing of type text out of source lines.
- **One AST field for `returns`.** Script, import-script, named-prompt and prompt-expression `returns` are a `TypeExpr` (a `type_ref` node replaces `returnsRef`). The validator, type world and runtime read that tree. No layer re-parses type text: delete `parseReturnsSchema` / `parseScriptReturnsSchema` / `schemaFieldNames` on strings, or make them thin wrappers used only for text that genuinely arrives at run time.
- **One spelling.** A `returns` takes an unquoted type expression, the same grammar as `type` and `def f(): T`:
  - `returns { status: "approve" | "reject", notes: string }`
  - `returns [Item]`
  - `returns Review`
  
  The quoted-string form becomes `E_PARSE` with a hint showing the unquoted form. Update every `.jh` file in the repo, the docs, the examples and test fixtures. The language rules on what a prompt or script may return stay as they are. Only how they are written and stored changes.
- **Optional on the type.** Model it in the type itself: an `optional` wrapper node, or an `optional` flag on the node. Do it consistently, so a field, a parameter, a def return and a `fold` accumulator all read it the same way. Remove `paramOptional`, `returnTypeOptional` and `accTypeOptional` as separate flags. Positions that forbid `T?` still report the same errors.
- **Names by resolution, not case.** A scalar is one of the keywords `string`, `number`, `boolean`. Anything else is a type reference, resolved by the type world. Drop the uppercase rule, or keep it as an explicit, documented naming rule checked in one place.
- **One printer.** `jaiph format` prints every type through one `TypeExpr` printer. No string heuristics.
- **No behavior change** beyond the syntax above: the same programs type-check the same way, and runtime checks of script output, prompt answers and entry arguments give the same results and messages.

### Acceptance

- Grep checks:
  - `grep -rn "returns?: string" src/types.ts` is empty;
  - `src/prompt-schema.ts` has no tokenizer, or is deleted with its grammar moved under `src/parse/`;
  - no `src/parse` file slices type text out of a source line to parse it.
- Parser tests:
  - every type position, including nested records, arrays of records, enums, optional fields and `T?` where allowed;
  - exact error columns for a bad token deep inside a type (`def f(r: { a: [strin] })` points at `strin`);
  - the quoted `returns "…"` error with its hint.
- The golden AST and compiler txtar fixtures are regenerated, and every diff in them is reviewed as intended.
- `jaiph format` round-trip tests for every position.
- A differential check: compile the repo's `.jh` corpus and the test fixtures before and after, after mechanically rewriting quoted `returns` to unquoted, and confirm the same diagnostics and runtime results. Build `dist` before and after the change and diff the two outputs over the corpus.
- docs/language.md, docs/grammar.md and docs/spec-typed-records.md describe one type grammar and one `returns` spelling.
- An Unreleased CHANGELOG entry marked Breaking, with the migration from `returns "{ … }"` to `returns { … }`.

## Review and fix the TypeExpr parsing rework

Completed: 2026-12-16

Review the change that moved every type annotation onto one `TypeExpr` AST parsed from the main token stream, with one unquoted `returns` spelling and optionality on the type (queue task "Parse every type annotation into one TypeExpr AST from the main token stream"), then fix what the review finds. If that task has not landed, say so in the PO notes and complete this one with no code change.

### Finding the change

Use `git log --oneline` on the current branch. Pick the commits whose messages or CHANGELOG Unreleased entries cover type parsing, `TypeExpr`, `returns` syntax, or the removal of the schema-string path, and review their combined diff.

### What to check

- **No text path left:**
  - no layer (validator, type world, runtime, formatter, MCP / serve schema generation, the test runner, editor tooling) still re-parses type text or carries a type as a string;
  - no stale `returnsRef` / `paramOptional` / `returnTypeOptional` / `accTypeOptional` reads;
  - comments describing the old "flat returns schema" are gone.
- **Grammar edge cases:**
  - deeply nested records and arrays;
  - an enum containing `,` `}` `]` `?` or escaped quotes;
  - a multi-line record type in a `returns`;
  - comments inside a multi-line type;
  - a trailing separator;
  - a reserved field name;
  - `T?` in every allowed and forbidden position;
  - a type name that is lowercase or shadows a scalar.
- **Error positions:** exact line and column for errors inside types, including multi-line ones.
- **Migration:**
  - the quoted `returns "…"` error and hint are right;
  - every `.jh` file in the repo, docs sample, example and fixture uses the new form;
  - the docs sample compile test covers the changed docs. That test only parses code fences that start at column 0 in docs/*.md, so check indented examples by hand.
- **Behavior parity:** runtime checks of script output, prompt answers, entry arguments and mocks give the same results and messages as before. The MCP / serve JSON schemas are unchanged for the same types.
- **Formatter:** idempotent on every type position, and multi-line records keep their layout rules.
- **Editor grammars:** tree-sitter and VS Code / Zed highlighting accept unquoted `returns { … }` without ERROR nodes.
- **Docs and CHANGELOG:** the Breaking entry and migration are accurate, and the released notes are unchanged.

### Required behavior

Fix every confirmed finding in this task. A finding left unfixed goes in the PO notes with the reason.

### Acceptance

- The PO notes list each finding, whether it was fixed, and the covering test.
- Every fix has a test that fails without it.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.

## Nested defs read the scope they are declared in, not the caller's

Completed: 2026-12-16

A nested def is documented as closing over the names visible where it is declared ("lexical scope", docs/language.md "Nested def"). At run time it reads the caller's bindings at the moment of the call instead.

### Current behavior

`executeLocalDef` (`src/runtime/kernel/node-workflow-runtime.ts`) builds the child scope from `callerScope`: its `vars`, `records`, `scalars`, `handles` and `absent` as they are when the call runs. Any binding that shadows an enclosing name between the declaration and the call leaks in:

```
export def main() {
  const who = "outer"
  def inner() {
    return "${who}"
  }
  const xs = ["shadow"]
  const a = [inner() for who in xs]
  log "${a}"
  if who == "outer" {
    const who = "branch"
    log "${inner()}"
  }
}
```

This logs `["shadow"]` and `branch`; it should log `["outer"]` and `outer`. The typed variant is worse: the validator types an enclosing `n: number` as a number inside the nested def (since 60ded402), but a call from inside `[inner() for n in strs]` hands it the string element.

### Required behavior

- A nested def resolves its free names against the scope at its declaration point: the enclosing params and the `const`s, captures and nested decls declared before the `def` line, with their values and static types. Names bound later in the enclosing body, or at the call site (comprehension/`for`/`fold` variables, branch-local consts), are not visible to it unless they are its own parameters.
- Self-recursion and earlier sibling nested decls keep working as today.
- The validator and the runtime agree: whatever the validator lets the body read, the runtime binds with the same value and type.
- The same holds for a nested `prompt` declaration if it has the same caller-scope behaviour (check `typedWithout` callers).

### Acceptance

- The program above logs `["outer"]` and `outer`; a regression test pins both, plus the typed comprehension case.
- Existing nested-def tests (`node-workflow-runtime.literal-scalar-type.test.ts`, the nested-def runtime and validator tests) still pass.
- docs/language.md "Nested def" states the rule in one or two sentences.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass. Unreleased CHANGELOG entry.

## A mock def can return a number or boolean literal, and its return is checked against the real def

Completed: 2026-12-16

### Current behavior

For `def flag(): boolean` (and `: number`, or a record type with such fields), a `.test.jh` mock cannot return a literal of that type:

- `mock def m.flag() { return false }` passes validation, although in a normal def `return false` is `unknown identifier "false"`. At run time it fails `root expected boolean, got string`.
- `return "true"` / `return "3"` fail the same way at run time.
- The only working forms are indirect: `const r = { n: 3 }` then `return r.n`, or a typed `const`.
- The validator does not check a mock def body's `return` against the real def's declared return type, so these mismatches surface only when the test runs.
- docs/testing.md says nothing about it.

### Required behavior

- A mock def's body is validated with the real def's parameter types (already done) and its return type: every `return` must be assignable to the real def's declared return, with the same messages a normal typed def gives.
- A bare `true` / `false` / number literal in `return` is accepted where the return type (or the field) is `boolean` / `number`, in mocks and in normal typed defs alike, and binds the JSON value. Decide whether `return 3` / `return false` becomes valid in every typed def (preferred, matching `const v: number = 3`) and document it; untyped defs keep returning text.
- docs/testing.md shows a mock returning a boolean and a number.

### Acceptance

- `.test.jh` cases: a mock returning `false`, `3`, and `{ ok: true, n: 2 }` for typed defs pass; a mock returning `"x"` for `: boolean` is `E_VALIDATE` at compile time.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass. Unreleased CHANGELOG entry.

## Small type-checker fixes: duplicate record fields, optional in the missing-return message, canonical number text

Completed: 2026-12-16

Three independent small fixes found in review. Each needs a test that fails without it.

### Current behavior

1. A record type with a duplicate field name is accepted silently: `type R = { a: string, a: number }`, and the same inline (`def f(r: { a: string, a: number })`, `returns { a: string, a: string }`). A record literal with a duplicate key is already rejected.
2. The definite-return error drops the `?`: `def f(): O? { if x == "a" { return o } }` reports `def "f" declares : O but can finish without returning one`. It should say `: O?` (`validateDef` in `src/transpile/validate-def-scope.ts` builds the name from the unwrapped type).
3. Number text is inconsistent. Since typed values landed, a number bound to a name prints canonically (`const v = p ?? 1.50` then `${v}` prints `1.5`; `const w: number = 2.50` prints `2.5`), but the same default inline, `${p ?? 1.50}`, still prints `1.50`. A number literal anywhere should print the same canonical JSON text.

### Required behavior

1. A duplicate field name in any record type is `E_VALIDATE duplicate field "a"` (or `E_PARSE`, matching the record-literal check) at the second occurrence.
2. The message prints the declared type with its `?`.
3. `${p ?? 1.50}` prints `1.5`, like the bound form. Check other inline literal-default paths (`${x ?? 3.0}`, `match` arms with number literals) for the same rule.

### Acceptance

- One test per item; CHANGELOG notes the number-text change alongside the existing "number literals print in canonical form" sentence.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.

## Clearer type error messages and positions after the TypeExpr rework

Completed: 2026-12-16

An old-vs-new compiler differential of the TypeExpr rework (0ddf92a8) found these message/position problems. None changes what a valid program does.

### Current behavior

1. **Unterminated `'` in a type.** The main lexer reads `'` as a one-line script before the type parser sees it:
   - `const r = prompt "x" returns '{ a: string` (no closing quote) → `unterminated one-line script: no closing '`. Before: `single-quoted strings are not supported; use double quotes`.
   - `type R = { a: 'x }` → the same script message. Before: `unexpected character "'" in type`.
   With the closing quote present it already says "single-quoted strings are not supported".
2. **"must be a record" points at the statement, not the type.** `const r = prompt "x" returns [{ a: string }]` and `returns string` report `E_VALIDATE returns type "…" must be a record` at the statement start (`2:3`); `script s = 'echo 1' returns string` at `1:1`. The type node carries a location now; point at it. The message also nests quotes badly: `returns type "["{ role: string }"]"`.
3. **Unclosed multi-line record.** A prompt `returns { a: string` whose next line is the def's own `}` takes that brace as the record's and reports `E_PARSE unterminated block, expected "}"` at the def line. Add a hint naming where the record was opened (line:col of its `{`).
4. **Quoted-form hint flattens newlines.** For a multi-line quoted `returns "…"` containing a `# c` comment line, the `E_PARSE` hint suggests `returns { # c role: string }`, which comments out the rest when pasted. Keep line breaks, or drop comments from the hint.

### Required behavior

Each case gets a message that names the real problem at the token that caused it, as listed above.

### Acceptance

- `test-fixtures/compiler-txtar/parse-errors.txt` / `validate-errors.txt` cases for each, with exact line:col.
- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass. Unreleased CHANGELOG entry.

## Review and fix the follow-up fixes (nested-def scope, mock returns, type-checker fixes, type error messages)

Completed: 2026-12-16

Review the four tasks above as landed, and the earlier fix commit 60ded402 (nested-def static types, dotted-field `match` arms, escaped-quote `if` operands, def-header stray-token error).

### What to do

- Read each commit's diff. For every change, write adversarial `.jh` programs and run them with `jaiph run --raw` and `jaiph test`: nested defs inside comprehensions, `for`, `fold`, `catch`/`recover`, async branches, recursion, nested-in-nested; mocks of imported defs; record/array returns with number/boolean fields.
- Check that the validator and the runtime agree on every name's type and value inside a nested def.
- Check `jaiph format` round-trips every new form, and that docs examples still compile.
- Fix every confirmed finding in this task, each with a test that fails without it. A finding left unfixed goes in the completion notes with a reason.

### Acceptance

- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.

## No shadowing: a name bound once is never bound again where it is visible

Completed: 2026-12-18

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

## Add env { } for scripts and named prompts; keep use

Completed: 2026-12-18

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

## Go to declaration for scripts, prompts, defs, consts, types, and imports

Completed: 2026-12-18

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

## Remove use; env { } is the only host-key clause

Completed: 2026-12-18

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
