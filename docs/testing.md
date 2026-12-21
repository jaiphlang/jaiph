---
title: Write & run tests
permalink: /how-to/testing
diataxis: how-to
redirect_from:
  - /testing
  - /testing.md
---

# Write & run tests

This guide shows how to write a `*.test.jh` file with mocked prompts and stubbed dependencies, and then run it with `jaiph test`. Each test block runs the def under test with the same interpreter that `jaiph run` uses, and then checks the output the def produced. [Coding loops](use-case-coding-loops.md) and [Agentic pipelines](use-case-agentic-pipelines.md) each end with a worked test.

`jaiph test` runs on the host in-process. It does not run the credential pre-flight, and it does not run hooks.

Mock every `prompt` step, and stub imported defs or scripts when you need to. If you leave a prompt unmocked, or a queued list of `mock prompt "…"` responses runs out, the runtime falls through to a real, live `prompt` call against the configured agent backend, the same way `jaiph run` would. One difference is that `jaiph test` turns off prompt retries by default by setting `JAIPH_PROMPT_RETRY=0`, so a prompt that falls through and errors fails right away instead of retrying on the production schedule. Set `JAIPH_PROMPT_RETRY` yourself when you want to test the retry behavior. A pattern-based `mock prompt { … }` block does not fall through: an unmatched prompt fails the test unless a `_` default arm catches it.

## Prerequisites

- The def under test lives in a separate `.jh` file you can import (recommended, and it keeps test files small).
- You know the def's parameters and what `prompt` calls it makes.

## 1. Create the test file

Test files end in `.test.jh`. By convention, keep them next to the module under test, or under a top-level `tests/` or `e2e/` directory.

```jh
import "workflow_greeting.jh" as w

test "runs happy path and prints PASS" {
  mock prompt "e2e-greeting-mock"
  const response = w.main()
  expect_contain response "e2e-greeting-mock"
  expect_contain response "done"
}
```

A test file can have any top-level construct (`import`, `config`, `def`, …), but the CLI only executes `test "..." { ... }` blocks. `#` line comments and blank lines are allowed between steps inside a test block.

## 2. Queue mock prompt responses

```jh
mock prompt "first response"
mock prompt "second response"
```

Multiple `mock prompt` lines queue in order, and one response is consumed per `prompt` call. Strings use double quotes. `\"` is the only escape, and every other backslash stays as written. For multi-line text, declare a test-block `const` with a `"""…"""` block and refer to it by name. A bare identifier refers to a test-block `const` declared earlier, as in `const greeting = "hi"` followed by `mock prompt greeting`. A queued `mock prompt` line is the keyword followed by exactly one response, either a `"…"` string or a bare `const` name. Any text after the response is `E_PARSE` (`mock prompt must be: …`) at the `mock` keyword's column, like every other test-block statement, so `mock prompt "a" x` is rejected.

To pick a response based on the content of the prompt, use the pattern form. Do not mix queued `mock prompt "…"` or `mock prompt <const>` lines with a `mock prompt { … }` block in one test, because the compiler rejects that with an `E_VALIDATE` error. Separate tests in the same file may use different styles:

```jh
mock prompt {
  /greeting/ => "hello"
  /farewell/ => "goodbye"
  _ => "default response"
}
```

Arms are checked from top to bottom, and the first match wins. A `/regex/` arm matches when its pattern is found anywhere in the prompt text. A `"string"` arm matches only when the whole prompt text equals it exactly. Without a `_` wildcard arm, an unmatched prompt fails the test. The same block can also be written on one line, with the arms separated by commas, as in `mock prompt { "a" => "x", _ => "z" }`. A comma inside a `"…"` response or inside a call's arguments (`f(x, y)`) does not split the arms. The arms follow the same rules as a [compact `match`](language.md#match-pattern-match). `jaiph format` keeps a one-line block on one line and a multiline block on multiple lines.

## 3. (Optional) Stub defs or scripts

Replace a def or script body for this test case. Parentheses are required:

```jh
mock def w.is_ready() {
  return false
}

mock def w.retries() {
  return 3
}

mock script w.helper() {
  echo "stubbed script"
}
```

`mock def` uses Jaiph steps in the body. `mock script` uses raw shell, the same as a real `script`. The parentheses can also declare parameters. A parameter receives the matching call argument by position, so a mock that reads its arguments should list the same parameters as the real def, as in `mock def w.greet(name) { return "hi, ${name}" }`. A mock parameter takes the type of the real def's parameter at the same position, so `mock def m.id(x) { return x }` for `def id(n: number): number` returns the number `3`, not the text `"3"`. An empty `()` ignores any arguments passed at the call site.

The compiler checks a `mock def` body as if it were the def it replaces. Every `return` in the mock must fit the real def's return type, and a mismatch is the same `E_VALIDATE` error a [typed def](language.md#def-return-types) gives, so a wrong mock fails before any test runs. In the example above, the real defs are `def is_ready(): boolean` and `def retries(): number`, so the mocks return the literals `false` and `3` directly. A mock for a record type can return a record literal, as in `return { ok: true, n: 2 }`. If the `is_ready` mock returned `"x"` instead, `jaiph test` would stop with `E_VALIDATE` (`def "w.is_ready" returns boolean: expected boolean, got string`).

A mock cannot drift from the real shape. When the mocked target declares a [type](language.md#type-declarations), the value the mock produces is checked against that type the moment it is consumed. The check uses the same checker a live reply, script, or return would use. A typed target is a `prompt … returns T`, a `script … returns T`, or a `def name(…): T`. A prompt mock is checked through the same JSON extraction a live reply uses. A typed script mock follows the [strict script rule](language.md#script), so its trimmed stdout must be exactly one JSON value. A typed def mock has the value its body returns checked against the return type. A mismatch fails that test with the live message plus the mock's source line, for example `mock prompt at line 7: prompt response is missing required field "score"`. An untyped target is unchanged, and any string passes through.

## 4. Run the def and capture output

```jh
const response = w.main()
const response = w.main("first", "second")     # 0+ comma-separated arguments
const response = w.main() allow_failure        # accept non-zero exit
```

The call captures the def's return value when the exit code is 0 and the return value is not empty. When the exit code is non-zero, it captures the runtime error string instead. In any other case, it captures the def's `*.out` files, read in sorted order and joined together. A step may call a script too, whether the test file declares it (`const r = mk()`) or imports it (`const xs = w.names()`). The call gets the same argument checks and result as a call in a def body. A [typed script](language.md#script) binds its checked record or list, which a later step can pass to a typed parameter.

### Pass arguments

A test step takes the same arguments as a [call in a def body](language.md#run-execute-a-def-or-script), and the compiler checks them with the same rules and error messages. A quoted argument keeps its exact text, including `(`, `)` and `,`. A bare identifier names a `const` from the test block or a module-level `const` of the test file. An unknown name is `E_VALIDATE`, and Jaiph never passes the name itself as text. A [record or array literal](language.md#record-literals) can fill a [typed parameter](language.md#typed-parameters), and the literal may span several lines. A literal that does not match the parameter type is `E_VALIDATE`. A string passed to a typed parameter is `E_VALIDATE`, even when the string holds valid JSON, so write a record or array literal instead. When a call fails at run time, the test fails with `def exited with status N` or `script exited with status N`, followed by the reason. The reason is the runtime error, such as the script's stderr, a `fail` message, a failed typed-result check, or an argument that did not bind. When there is no error, the reason is the step's output. A one-line reason follows the status on the same line. A longer reason is printed on the indented lines below it. Only its last 20 lines are kept, and a first line says how many earlier lines were left out.

### Read fields of a typed result

The capture of a [typed def](language.md#def-return-types) is a record. A later `const` in the test block can read a field path of it, with indexing and `.length`, and the path has the same type it would have in a def body. An [optional](language.md#optional-values) path, which includes any index, needs `?? <default>`.

```jh
test "picks a provider" {
  # agents.has_capacity(readings: [Reading]) returns { ok: boolean, picks: [string] }
  const out = agents.has_capacity([
    { provider: "claude", logged_in: true },
  ])
  const first = out.picks[0] ?? "none"
  const count = out.picks.length
  expect_equal first "claude"
}
```

## 5. Assert on the captured value

```jh
expect_contain     response "expected substring"
expect_not_contain response "unwanted text"
expect_equal       response "exact expected value"
```

The second argument is either a double-quoted literal or a test-block `const` name (bare identifier, not quoted). A record capture compares as its canonical JSON, which is the same text `${out}` gives in a def body. So `expect_equal a b` between two record captures compares their canonical JSON, and the result doesn't depend on whitespace. When `expect_equal` fails, it prints both values, and it shortens any value longer than 200 characters.

## 6. Run the tests

Run `jaiph test` to discover and run every `*.test.jh` under the workspace. The runner discovers `*.test.jh` files recursively. A bare `jaiph test` walks every subdirectory under the workspace root, which includes installed libraries under `.jaiph/libs/`, so any test files that ship inside a library run too. Pass a directory (`jaiph test ./e2e`) or a single `*.test.jh` file to narrow the run, and see [CLI — `jaiph test`](cli.md#jaiph-test) for every invocation form and the exit-0-on-no-match behavior.

### Grant `env` keys with `--env`

Unlike `jaiph run`, `jaiph test` runs no grant pre-flight, so the keys a script's `env { }` clause requests are absent from the spawned subprocess unless you grant them with `--env`. See [Environment variables — Script subprocess environment](env-vars.md#script-env) for the `--env KEY` / `--env KEY=VALUE` grammar and the `E_ENV_*` codes.

## Verification

A passing run prints one block per case, then `✓ N test(s) passed`, and exits 0:

```
testing workflow_greeting.test.jh
  ▸ runs happy path and prints PASS
  ✓ 0s
✓ 1 test(s) passed
```

A failure prints the failing assertion and exits non-zero:

```
  ▸ handles error case
  ✗ expect_contain failed: "response" (42 chars) does not contain "expected" 1s

✗ 1 / 2 test(s) failed
  - handles error case
```

## Related

- [Architecture, test runner integration](architecture.md#test-runner-integration-testjh-in-the-kernel). How `runTestFile` reuses the same module graph and runtime as `jaiph run`.
- [Configure backend & model](configure-backend.md). Defs under test still read `config { … }`, so pin agent settings in env when CI must be deterministic.
- [Authenticate agent backends](agent-auth.md). Only needed when a test reaches a live `prompt`. Fully mocked suites skip agent credentials and the `jaiph run` pre-flight.
- [Pass a host key to a script](script-env.md). How `env { }` clauses and `--env` grant environment variables to script and named-prompt spawns.
