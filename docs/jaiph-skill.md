---
name: write-jaiph-programs
description: Writes and modifies Jaiph programs that orchestrate native control flow, scripts in multiple languages, and AI prompts. Use when creating, editing, debugging, or testing .jh and .test.jh files.
title: Agent Skill
permalink: /jaiph-skill
diataxis: contributor
redirect_from:
  - /jaiph-skill.md
---

# Write Jaiph programs

Use this checklist when creating or changing Jaiph programs. Jaiph turns an agent's usual mix of prompts, Bash or `sed`, Python, Node, and other tools into a repeatable program. Keep workflow control in Jaiph, deterministic implementation in scripts, and judgment-driven work in prompts. This skill is not a language reference. Exact syntax lives at [https://jaiph.org/reference/grammar](https://jaiph.org/reference/grammar); semantics live at [https://jaiph.org/reference/language](https://jaiph.org/reference/language). When this page and the compiler disagree, the compiler wins.

## Design the workflow first

Classify every operation before writing code:

| Need | Use |
|---|---|
| Composition, branching, loops, concurrency, recovery, or data flow | Native Jaiph in a `def` |
| Deterministic computation, filesystem/process access, or an existing CLI/library | `script` in Bash, Python, Node, or another interpreter |
| Work requiring model judgment or generation | `prompt`; capture the result with `const`, and use [typed returns](https://jaiph.org/reference/language#prompt-agent-interaction) when downstream steps need fields |
| Decoupled message dispatch | `channel` and `send` |

When a task would normally produce nested one-off Python, `sed`, Node, or Bash calls, lift each repeatable operation into a small named `script` and compose those scripts with prompts in a `def`. The result should run again without reconstructing the command chain. Reuse imported modules and nearby definitions before adding another implementation. Do not use a prompt for deterministic work.

Native orchestration includes `if`, `match`, `for`, `async`, `stdin` pipelines, `catch`, `recover`, `return`, logging, and failure. Read [Language](https://jaiph.org/reference/language) before recreating any of these inside a script.

Scripts and tool-capable prompts run as the user who launched Jaiph; Jaiph is not a process sandbox. Use a container, pod, CI runner, or dedicated user when isolation is required. See [Deploy Jaiph](https://jaiph.org/how-to/deploy).

## Working polyglot example

```jaiph
script extension_counts = python3'''
  import collections
  import pathlib
  import sys

  root = pathlib.Path(sys.argv[1])
  counts = collections.Counter(
      path.suffix or "<none>" for path in root.rglob("*") if path.is_file()
  )
  for suffix, count in sorted(counts.items()):
      print(f"{suffix}: {count}")
'''

script write_report = node'''
  const fs = require("fs");
  const chunks = [];
  process.stdin.on("data", chunk => chunks.push(chunk));
  process.stdin.on("end", () => {
    fs.writeFileSync(process.argv[2], Buffer.concat(chunks));
  });
'''

export def main(root, output) {
  const counts = extension_counts(root)
  const report = prompt """
    Explain this source-tree composition and identify likely maintenance risks:
    ${counts}
  """
  stdin report -> write_report(output)
  return report
}
```

This keeps sequencing and data flow in Jaiph, deterministic inspection in Python, model judgment in a prompt, and file writing in Node. For script fences, arguments, prompt capture, and data transfer, follow [Language](https://jaiph.org/reference/language).

## Handle data deliberately

Calls return an output handle. Before capturing, interpolating, passing, or streaming one, follow [Value types](https://jaiph.org/reference/language#value-types) and [Arguments and stdin](https://jaiph.org/reference/language#arguments-and-stdin).

## Type structured data

Declare a shape once (`type Report = { findings: [Finding] }`) and put `returns Report` on the `prompt` or `script` that produces it. Only those and typed entry-def parameters turn text into a record; there is no `as`. Build records with literals (`{ … }`, `[ … ]`; a field may hold a call or a prompt, and a call field may be `async` to fan out concurrently), map a list with a comprehension (`[f.name for f in r.files]`, or `[async review(f) for f in r.files]` to fan out) rather than a `for` that appends, type defs (`def triage(r: Report): Report`), loop over arrays with `for`, reach a single element by position with `xs[i] ?? default` (indexing is optional), take a count with `xs.length`, join an array of scalars into text with `xs.join(", ")` (`string`; `string?` on an optional array), and split text into a list with `out.lines()` or `s.split(",")` (so `for path in out.lines()` loops over a command's output lines). A record becomes canonical JSON wherever a string is expected. When each round of a loop needs the previous round's result (a rolling summary, a draft refined document by document), carry state across steps with a postfix `fold` (`r.chunks fold (acc: string = "", chunk) { … return … }`); its `return` yields the next accumulator and there is no mutation. Follow [Type declarations](https://jaiph.org/reference/language#type-declarations), [Record literals](https://jaiph.org/reference/language#record-literals), [Comprehensions](https://jaiph.org/reference/language#comprehensions), and [fold](https://jaiph.org/reference/language#fold).

## Choose how users invoke it

The same `.jh` program can run from the CLI, expose tools over MCP, or serve an HTTP API. Treat exported def names, comments, and parameters as a public interface. In an exported def's leading comment, a `# <param>: text` line documents that parameter in the MCP and OpenAPI schemas; see [MCP server in 30 seconds](https://jaiph.org/how-to/mcp).

- Use `jaiph run <file.jh> [args…]` for a command-line program with `export def main`; see [CLI](https://jaiph.org/reference/cli).
- Use `jaiph mcp <file.jh>` to expose exported defs as MCP tools over stdio; see [MCP server in 30 seconds](https://jaiph.org/how-to/mcp).
- Use `jaiph serve <file.jh>` to expose exported defs through REST, OpenAPI, Swagger UI, and HTTP MCP; see [Serve defs over HTTP](https://jaiph.org/how-to/serve).

## Your authoring loop

1. Inspect nearby `.jh` and `*.test.jh` files for reusable imports, defs, scripts, prompts, and project conventions.
2. Classify each operation using the table above; make inputs, outputs, failure paths, and the intended CLI, MCP, or HTTP surface explicit.
3. Write the smallest coherent change. Read the owner page instead of guessing syntax.
4. Format: `jaiph format <file…>`.
5. Compile: `jaiph compile <file-or-dir>`. Fix every reported diagnostic. To review a workflow's shape, `jaiph graph [--def <name>] [-d <n|all>] <file.jh>` prints its execution flow as a Mermaid flowchart (validates only, runs nothing).
6. Add or update `*.test.jh` coverage. Mock every prompt, then run `jaiph test <file-or-dir>`.
7. Run `jaiph run <file.jh> [args…]` for an end-to-end check when its external effects and agent calls are intended.
8. Inspect recorded outputs under `.jaiph/runs/` when debugging or validating behavior; see [Save artifacts](https://jaiph.org/how-to/artifacts).

Do not claim completion until formatting, compilation, and relevant tests pass. The full command surface and flags live at [CLI](https://jaiph.org/reference/cli).

## Authoring mistakes to check for

This skill is published independently of the Jaiph repository. Open the absolute owner URL; do not resolve a relative path.

- Missing `()` on a definition or call site (a bare `h` is a def; write `h()`) — see [https://jaiph.org/reference/grammar](https://jaiph.org/reference/grammar).
- Using `while` or `try` (loop with `for <name> in <list>` or `recover`, and handle failure with `call() catch (err) { … }`) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Chaining a call statement with `||` or `&&` (handle failure with `call() catch (err) { … }` instead) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Single-quoting text (strings use double quotes like `"hello"`, and `'…'` is only an inline-script body) — see [https://jaiph.org/reference/grammar](https://jaiph.org/reference/grammar).
- Leaving prompt text unquoted (it must be a quoted string or `"""` block). A `returns` type is unquoted, like a `type` declaration (`returns Review`, `returns { verdict: string }`, `returns [Item]` on a script) — the old quoted form `returns "{ verdict: string }"` is `E_PARSE` — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Writing `if` without a comparison, or round-tripping through a script just to compare two numbers — use `if x == "value" { … }` (right side a string, regex, or number; a `boolean` field is `if r.ok == true { … }`, never `== "true"`) and compare numbers directly with `<`, `<=`, `>`, `>=` (`if r.score < 7`, `if r.issues.length > 0`); both sides must be `number`, and there is no arithmetic in a condition (`arithmetic is not supported; compute it in a script`). A condition may call a def or script (`if is_src(f) == true`) and combine comparisons with `&&`, `||`, and `!( … )`, so you don't need nested `if`s or a helper field — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Writing an untyped parameter default (`name = "x"`) — a default needs a type: write `name: string = "x"`; `name: T? = x` is rejected too (a parameter is either optional or defaulted, not both) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language#typed-parameters).
- Trying to turn a JSON string into a record in the program (there is no `as`; declare `returns T` on the prompt or script that produced it) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- JSON-quoting a `string` argument on `jaiph run` (a `string` / `string?` / string-enum parameter takes the raw command-line text, so write `jaiph run f.jh hello`, not `'"hello"'`; only `number`, `boolean`, record, and array arguments are JSON) — see [https://jaiph.org/reference/cli](https://jaiph.org/reference/cli).
- Using an optional value without `??` (reading a `T?` field, binding, or return bare is `E_VALIDATE`; write `<expr> ?? <default>`, where the default is a literal or a bare name) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Looping with `for` just to reach one element by position — index it directly with `xs[i] ?? <default>` (indexing is optional) or take the count with `xs.length` — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Capturing without `const`, or reusing a name that is already visible (no shadowing) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- `$name`, `$(…)`, or `${var:-default}` in an orchestration string instead of a script body — use `${name}` for a reference, or `\$` for a literal `$` (`\${HOME}`, `cost \$5`) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Interpolating a prompt result into shell code instead of passing it through argv or `stdin` — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Not forwarding a parameter to a called def (`impl(task)`, not `impl()`) — see [https://jaiph.org/reference/language](https://jaiph.org/reference/language).
- Requesting a host env key without a `use KEY` or `env { … }` clause plus a matching `--env` grant — see [https://jaiph.org/reference/env-vars](https://jaiph.org/reference/env-vars).
- Leaving any prompt path unmocked in a `*.test.jh` file — see [https://jaiph.org/how-to/testing](https://jaiph.org/how-to/testing).

## Related

- [https://jaiph.org/reference/language](https://jaiph.org/reference/language) — what every construct means.
- [https://jaiph.org/reference/grammar](https://jaiph.org/reference/grammar) — the exact syntax and EBNF.
- [https://jaiph.org/reference/cli](https://jaiph.org/reference/cli) — commands, flags, and invocation.
- [https://jaiph.org/reference/configuration](https://jaiph.org/reference/configuration) — config keys and precedence.
- [https://jaiph.org/how-to/testing](https://jaiph.org/how-to/testing) — write and run `*.test.jh` tests.
- [https://jaiph.org/how-to/mcp](https://jaiph.org/how-to/mcp) — expose exported defs as MCP tools.
- [https://jaiph.org/how-to/serve](https://jaiph.org/how-to/serve) — expose exported defs over HTTP and HTTP MCP.
- [https://jaiph.org/how-to/artifacts](https://jaiph.org/how-to/artifacts) — inspect recorded outputs and publish artifacts.
