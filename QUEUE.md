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

## Store number and boolean values with their type instead of converting text #dev-ready #in-progress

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

## Keep number and boolean types on every path into and out of a def #dev-ready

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

## Remove leftover text-to-type guessing for number and boolean values #dev-ready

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

## Review and fix the typed number and boolean value work #dev-ready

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

## Let conditions call defs and scripts and combine with &&, || and parentheses #dev-ready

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

## Review and fix calls, &&, || and parentheses in conditions #dev-ready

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

## Add s.lines() and s.split(sep) to turn a string into a list #dev-ready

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

## Review and fix s.lines() and s.split(sep) #dev-ready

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

## Parse every type annotation into one TypeExpr AST from the main token stream #dev-ready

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

## Review and fix the TypeExpr parsing rework #dev-ready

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
