---
title: Coding loops
permalink: /use-cases/coding-loops
description: >-
  Write a check-and-fix loop as a short Jaiph program: run a check, give failures to an agent, retry until it passes. Reviewable, testable, and safe in CI.
diataxis: use-case
mermaid: true
---

# Coding loops

A coding loop runs a check, gives any failure to an agent, and runs the check again until it passes. Jaiph writes that loop as a short program. The same job then runs the same way every time, on your laptop or in CI, and you can test it before you trust it with your code.

## What you get

- **Steps you can review.** The order of the work lives in a file that you read and review like any other code. The agent decides how to fix a failure. It does not decide which steps to run.
- **A check the agent can't skip.** A script decides when the work is done. The loop below ends when the type check passes, not when the agent says it has finished.
- **A limit on retries.** `recover` runs the check again after each fix, up to 10 times by default (set `run.recover_limit` to change it). After that, the run fails and tells you which step failed.
- **A record of every step.** Each run saves the output of every step under `.jaiph/runs/`, so you can see what the agent changed and why a check failed.

## The program

This program moves every file that still uses an old HTTP client to `fetch`. It finds the files with `git grep`, asks an agent to change one file at a time, and runs the type check after each file. When the check fails, the agent gets the errors and tries again.

```jh
#!/usr/bin/env jaiph

# Find the work: every source file that still imports the old client.
# "|| true" keeps an empty result from failing the run.
script find_targets = '''
  git grep -l "old-http-client" -- 'src/*.ts' || true
'''

# The check that decides when a file is done. The agent can't skip it.
script typecheck = 'npx tsc --noEmit'

def migrate(path) {
  # The agent does the part that needs judgment: rewriting one file.
  prompt """
    Move ${path} from old-http-client to fetch.
    Keep the behaviour the same and change only this file.
  """

  # The loop: when the check fails, the agent gets the errors and
  # fixes them, then the check runs again (up to 10 times by default).
  typecheck() recover (failure) {
    prompt """
      The type check failed after the change to ${path}. Fix it.
      ${failure}
    """
  }
}

export def main() {
  const found = find_targets()
  const files = found.lines()

  # One file at a time, so each change stays small and each failure
  # points at the file that caused it.
  for path in files {
    migrate(path)
  }
  return "migrated ${files.length} files"
}
```

`jaiph graph ./migrate.jh` draws the loop without running anything:

<div class="graph-sample" data-graph-sample="coding-loops" data-graph-block="1">
<div class="graph-render" role="img" aria-label="Execution flow of migrate.jh"></div>
{% raw %}<script type="text/plain" data-graph-mermaid>
flowchart TD
  classDef term fill:#ffffff,stroke:#8a938d,color:#1d2420
  classDef input fill:#fff3d1,stroke:#b7871a,color:#4d3600
  classDef def fill:#dce7fb,stroke:#3563c9,color:#132f66,stroke-width:1.5px
  classDef script fill:#e2f1e7,stroke:#3a8657,color:#163b25
  classDef prompt fill:#eee2fd,stroke:#7646d6,color:#381a72
  classDef loop fill:#f1f2f1,stroke:#5f6762,color:#1d2420

  subgraph g2 ["<b>def</b> migrate"]
    n5(["start"]):::term
    n6[/"in: path"/]:::input
    n7["<b>prompt</b> #quot;Move $#123;path#125; from old-http-client to...#quot;"]:::prompt
    n8["<b>script</b> typecheck()"]:::script
    n9["<b>prompt</b> #quot;The type check failed after the change...#quot;"]:::prompt
    n10(["end"]):::term
  end
  subgraph g1 ["<b>def</b> main"]
    n1(["start"]):::term
    n2["found = <b>script</b> find_targets()"]:::script
    n3{{"for path in files"}}:::loop
    n4[["<b>def</b> migrate(path)"]]:::def
    n11(["end"]):::term
  end

  n1 --> n2
  n2 --> n3
  n3 --> n4
  n4 --> n5
  n5 --> n6
  n6 --> n7
  n7 --> n8
  n8 -. "<b>recover</b>" .-> n9
  n9 -->|"retry"| n8
  n8 --> n10
  n10 -->|"next"| n3
  n3 -->|"done"| n11

  style g1 fill:#f6f7f6,stroke:#b9c0bb,color:#1d2420
  style g2 fill:#f6f7f6,stroke:#b9c0bb,color:#1d2420
  linkStyle 7 stroke:#b42318,color:#b42318
</script>{% endraw %}
</div>

## Run it

Save the program as `migrate.jh` in your repository and run it:

```bash
jaiph run ./migrate.jh
```

The `prompt` steps use Claude by default. To use Cursor or Codex, or to set up credentials, see [Configure the agent backend](configure-backend.md) and [Authenticate agent backends](agent-auth.md). The agent edits files as the user who runs Jaiph, so start on a clean branch.

## Test the loop

You can check the loop's logic without an agent, a repository, or an API key. A test replaces the scripts and queues one agent reply per `prompt`:

```jh
import "migrate.jh" as m

test "migrates each file and stops when the types check" {
  mock script m.find_targets() {
    printf 'src/a.ts\nsrc/b.ts\n'
  }
  mock script m.typecheck() {
    exit 0
  }
  mock prompt "done"
  mock prompt "done"
  const out = m.main()
  expect_equal out "migrated 2 files"
}
```

```bash
jaiph test ./migrate.test.jh
# ✓ 1 test(s) passed
```

Tests like this run in CI with every change to the program. [Write & run tests](testing.md) shows the other mock forms.

## Loops with the same shape

Swap the scripts and the prompt, and the same loop handles other chores:

- **Fix failing tests.** Run the test suite, and recover with the failure output. The first sample on [jaiph.org](/) is this loop in four lines.
- **Clear lint errors.** Run the linter on one directory at a time, and give the agent only that directory's errors.
- **Bump a dependency.** Update the version, then run the build and the tests, and recover until both pass.
- **Apply a codemod.** Run the codemod, then let the agent fix the cases that the codemod could not handle.

## Why not just ask the agent?

An agent on its own plans the steps again on every run. It can stop early and say the work is done when it is not, and when something goes wrong you have a long transcript to read. A shell loop around the agent's CLI fixes some of this, but then you write the retries, the logging, and the tests yourself. In Jaiph they are part of the language. [Why Jaiph](why-jaiph.md) explains the design.

## Go further

- [Your first agent run](first-agent-run.md) is a step-by-step tutorial for your first `prompt`.
- [`catch` and `recover`](language.md#catch-and-recover) covers both failure forms and the retry limit.
- [Deploy jaiph](deploy.md#in-ci) shows how to run a loop in CI.
- [Save artifacts](artifacts.md) shows how to keep files that a run produces.
- The [Agent Skill](jaiph-skill.md) teaches your coding agent to write programs like this one for you.
