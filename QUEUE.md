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

## Nested defs read the scope they are declared in, not the caller's #dev-ready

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

## A mock def can return a number or boolean literal, and its return is checked against the real def #dev-ready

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

## Small type-checker fixes: duplicate record fields, optional in the missing-return message, canonical number text #dev-ready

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

## Clearer type error messages and positions after the TypeExpr rework #dev-ready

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

## Review and fix the follow-up fixes (nested-def scope, mock returns, type-checker fixes, type error messages) #dev-ready

Review the four tasks above as landed, and the earlier fix commit 60ded402 (nested-def static types, dotted-field `match` arms, escaped-quote `if` operands, def-header stray-token error).

### What to do

- Read each commit's diff. For every change, write adversarial `.jh` programs and run them with `jaiph run --raw` and `jaiph test`: nested defs inside comprehensions, `for`, `fold`, `catch`/`recover`, async branches, recursion, nested-in-nested; mocks of imported defs; record/array returns with number/boolean fields.
- Check that the validator and the runtime agree on every name's type and value inside a nested def.
- Check `jaiph format` round-trips every new form, and that docs examples still compile.
- Fix every confirmed finding in this task, each with a test that fails without it. A finding left unfixed goes in the completion notes with a reason.

### Acceptance

- `npm test`, `npm run lint`, `npm run arch:check`, `bash e2e/test_all.sh` pass.
- An Unreleased CHANGELOG entry for any user-visible fix.
