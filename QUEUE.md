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

## fold: `xs fold (acc, x) { return … } ?? default`

Not dev-ready: build it only when a real program needs it (a rolling summary, a draft refined document by document, a plan updated after each step). Until then, a script handles aggregation. Design agreed 2026-12-07: postfix `fold`, shaped like `recover`; no assignment; the accumulator starts absent.

Every binding in Jaiph is immutable, and this keeps it that way. The one gap is a loop where each round needs the previous round's result. A comprehension can't express it, because its elements are independent. A script can carry state but can't call prompts. Close the gap with a postfix `fold` on an array, shaped like `call() recover (err) { … }`:

```jaiph
const summary = r.chunks fold (acc, chunk) {
  return prompt "Summary so far: ${acc ?? "(none)"}. Extend it with: ${chunk}"
} ?? ""
```

Semantics:
1. **Form:** `SOURCE fold (ACC, X) { body }`, valid wherever a value-producing call is (`const`, `return`). `SOURCE` is an array-typed name, field path, or index. An optional array needs `?? []`. The accumulator comes first, as in JS `reduce`, Python `reduce`, and Kotlin `fold`.
2. **The accumulator starts absent.** In the first round, `ACC` is absent. In each later round, it is the previous round's return value. `ACC` has type `R?`, where `R` is the type the body returns, so the body reads it with `??` (`acc ?? 0`, `acc ?? ""`). There is no initial-value syntax.
3. **The result is `R?`.** It is the last returned value, or absent for an empty source, so a definite use needs `??`: `const s = xs fold (acc, x) { … } ?? ""`. Write `?? ` directly after the closing `}`.
4. **Typing:** `R` is inferred from the body's `return` expressions. When a `return` depends on `ACC`, so that `R` cannot be inferred, the accumulator must be annotated: `fold (acc: Summary?, x)` (E_VALIDATE otherwise, with a hint to add the annotation). Every `return` must be assignable to `R`.
5. **`return` in a fold body returns the next accumulator**, not from the enclosing def. Every path through the body must `return` (E_VALIDATE otherwise); to keep the value, write `return acc` (with an annotation, or `return acc ?? <default>`). Document this explicitly in `docs/language.md` next to `catch` / `recover`.
6. **No assignment:** `ACC` and `X` are fresh immutable bindings in each round, and are not visible after the fold.
7. **Strictly sequential.** `async` anywhere in the body is E_VALIDATE. Each round is a child step in the run tree, labelled `[i]`.
8. **Failure:** a failing step fails the fold. `catch` / `recover` on steps inside the body work as usual. `catch` / `recover` on the fold itself is disallowed (bind the inputs first), like record literals.
9. **Nested:** an inner fold's `return` belongs to the inner body. An inner body can read the outer `acc` and `x`.
10. **No `map` / `filter` in this form.** Comprehensions cover them. `fold` has a postfix form only because a comprehension can't express it.

Open question: an early exit that keeps the current value (`break acc`). Leave it out unless a real program needs it.

## Allow `??` in record and array literal values #dev-ready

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

## Numeric comparisons `<` `<=` `>` `>=` in conditions #dev-ready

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

Acceptance:
- Parser tests: every operator, negative and decimal literals, a name on the right, `??` on the left, and a comprehension filter.
- Validator tests: a string subject with `<`; a string literal against a number subject; an optional subject without `??`; `==` with a number literal.
- Runtime tests: each operator at the boundary (`7 < 7` is false, `7 <= 7` is true); a decimal; a negative number; `.length > 0` on an empty and a non-empty array; a field-path-to-field-path comparison; a filter `[x for x in xs if x.n >= 2]`.
- Formatter round-trip.
- Docs: `docs/language.md` `if` and the comprehension filter; the `docs/grammar.md` `if_op` / `if_operand` EBNF and the validation catalog; the `docs/jaiph-skill.md` mistake list ("compare numbers with < > directly; compute in a script"; run `npm run build` afterwards). CHANGELOG under Unreleased.
- `npm test`, `npm run lint`, `npm run arch:check`, and `bash e2e/test_all.sh` pass.

## Publish jaiph to npm from the release workflow; make `jaiph use` npm-aware #dev-ready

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
