---
title: Agentic pipelines
permalink: /use-cases/agentic-pipelines
description: >-
  Build agentic pipelines in Jaiph: plan, build, and review stages that hand off typed records, run agents in parallel, and test every path with mocks.
diataxis: use-case
mermaid: true
---

# Agentic pipelines

An agentic pipeline moves one piece of work through several stages, such as plan, build, and review. Agents do the stages that need judgment, and scripts do the checks. In Jaiph each stage hands the next one a typed record, so an answer that does not match the agreed shape stops the run where it went wrong instead of confusing the next agent.

## What you get

- **Typed handoffs.** `prompt … returns Plan` checks the agent's answer against the `Plan` type. A missing field or an unknown enum value fails that step. The compiler also checks every field you read, so a typo such as `plan.rsik` fails before the run starts.
- **Gates in code.** An `if` on a field decides what happens next. In the program below, a high-risk plan stops the run before any code changes.
- **Stages at the same time.** `async` starts several agents at once and waits for all of them, for example two reviewers with different focus.
- **Hand-offs without wiring.** A `send` puts a message on a channel, and every def that listens on that channel gets it. The sender does not need to know who listens.
- **Tests for the whole pipeline.** Mock each agent's answer and check every path, including the ones that fail.

## The program

This program takes an issue from plan to review. An agent plans the fix as small steps. A gate stops high-risk plans. The agent then makes one step at a time, with the tests run after each one. Two reviewers check the result at the same time, and a finished change is announced on a channel.

```jh
#!/usr/bin/env jaiph

# Who hears about a finished change. A sender never names the
# listener, so you can add listeners without touching main.
channel shipped -> announce

# The contracts between stages. Every agent answer is checked against
# one of these shapes before the next stage reads it.
type Plan = { steps: [string], risk: "low" | "high" }

type Review = { verdict: "approve" | "changes", notes: string }

# The check that every build step has to pass.
script run_tests = 'npm test'

def announce(summary) {
  log "Shipped: ${summary}"
}

# One reviewer. The focus argument lets the same def review for
# different concerns.
def review(focus, issue): Review {
  const r = prompt """
    Review the uncommitted changes for ${focus}.
    They should solve this issue:
    ${issue}
  """
  returns Review
  return r
}

export def main(issue) {
  # Stage 1, plan: the agent breaks the issue into small steps
  # and rates the risk.
  const plan = prompt """
    Plan a fix for this issue as a few small steps.
    ${issue}
  """
  returns Plan

  # Gate: a risky plan stops here, before any code changes.
  if plan.risk == "high" {
    fail "This change is high risk. A person should plan it."
  }

  # Stage 2, build: one step at a time, and the tests must pass
  # after each step before the next one starts.
  for step in plan.steps {
    prompt "Make this change: ${step}"
    run_tests() recover (failure) {
      prompt "The tests failed after: ${step}. Fix the code. ${failure}"
    }
  }

  # Stage 3, review: two reviewers work at the same time, and
  # reading the list waits for both of them.
  const reviews = [async review("correctness", issue), async review("security", issue)]
  for r in reviews {
    if r.verdict == "changes" {
      fail "Review asked for changes: ${r.notes}"
    }
  }

  # Stage 4, hand-off: tell every listener on the channel.
  send "${plan.steps.length} steps for: ${issue}" -> shipped
}
```

<div class="graph-sample" data-graph-sample="agentic-pipelines" data-graph-block="1">
<div class="graph-render" role="img" aria-label="Execution flow of ship_issue.jh"></div>
{% raw %}<script type="text/plain" data-graph-mermaid>
flowchart TD
  classDef term fill:#ffffff,stroke:#8a938d,color:#1d2420
  classDef fail fill:#fde2e2,stroke:#b42318,color:#7a1a12
  classDef input fill:#fff3d1,stroke:#b7871a,color:#4d3600
  classDef script fill:#e2f1e7,stroke:#3a8657,color:#163b25
  classDef prompt fill:#eee2fd,stroke:#7646d6,color:#381a72
  classDef send fill:#d8f1ee,stroke:#22857b,color:#0d3a35
  classDef channel fill:#d8f1ee,stroke:#22857b,color:#0d3a35
  classDef decision fill:#f1f2f1,stroke:#5f6762,color:#1d2420
  classDef loop fill:#f1f2f1,stroke:#5f6762,color:#1d2420
  classDef join fill:#8a938d,stroke:#8a938d,color:#8a938d

  subgraph g2 ["<b>def</b> announce"]
    n17(["start"]):::term
    n18[/"in: summary"/]:::input
    n19(["end"]):::term
  end
  subgraph g1 ["<b>def</b> main"]
    n1(["start"]):::term
    n2[/"in: issue"/]:::input
    n3["plan = <b>prompt</b> #quot;Plan a fix for this issue as a few...#quot;"]:::prompt
    n4{"<b>if</b> plan.risk == #quot;high#quot;"}:::decision
    n5(["<b>fail</b> #quot;This change is high risk. A person...#quot;"]):::fail
    n6{{"for step in plan.steps"}}:::loop
    n7["<b>prompt</b> #quot;Make this change: $#123;step#125;#quot;"]:::prompt
    n8["<b>script</b> run_tests()"]:::script
    n9["<b>prompt</b> #quot;The tests failed after: $#123;step#125;. Fix...#quot;"]:::prompt
    n10["reviews = "]:::script
    n11{{"for r in reviews"}}:::loop
    n12{"<b>if</b> r.verdict == #quot;changes#quot;"}:::decision
    n13(["<b>fail</b> #quot;Review asked for changes: $#123;r.notes#125;#quot;"]):::fail
    n14["<b>send</b> #quot;$#123;plan.steps.length#125; steps for: $#123;issue#125;#quot; → shipped"]:::send
    n15[("main inbox")]:::channel
    n16((" ")):::join
    n20(["end"]):::term
  end

  n1 --> n2
  n2 --> n3
  n3 --> n4
  n4 -->|"yes"| n5
  n4 -->|"no"| n6
  n6 --> n7
  n7 --> n8
  n8 -. "<b>recover</b>" .-> n9
  n9 -->|"retry"| n8
  n8 -->|"next"| n6
  n6 -->|"done"| n10
  n10 --> n11
  n11 --> n12
  n12 -->|"yes"| n13
  n12 -->|"no"| n11
  n11 -->|"done"| n14
  n14 --o|"↯ shipped"| n15
  n14 -->|"steps done"| n16
  n17 --> n18
  n18 --> n19
  n16 ==>|"deliver shipped"| n17
  n19 --> n20

  style g1 fill:#f6f7f6,stroke:#b9c0bb,color:#1d2420
  style g2 fill:#f6f7f6,stroke:#b9c0bb,color:#1d2420
  linkStyle 7 stroke:#b42318,color:#b42318
  linkStyle 16 stroke:#22857b,stroke-width:2px
</script>{% endraw %}
</div>

## Run it

Save the program as `ship_issue.jh` and pass the issue as the argument:

```bash
jaiph run ./ship_issue.jh "The cart page crashes when the cart is empty"
```

The `prompt` steps use Claude by default. See [Configure the agent backend](configure-backend.md) to pick another agent or a different model for each stage.

## Test every path

One test covers the path where everything goes well, and another covers the gate. The pattern form of `mock prompt` picks an answer by the prompt's text, so each stage gets the answer it expects:

```jh
import "ship_issue.jh" as s

test "ships when both reviewers approve" {
  mock script s.run_tests() {
    exit 0
  }
  mock prompt {
    /Plan a fix/ => "{\"steps\": [\"add a null check\", \"add a test\"], \"risk\": \"low\"}"
    /Review the/ => "{\"verdict\": \"approve\", \"notes\": \"looks good\"}"
    _ => "done"
  }
  const out = s.main("Crash when the cart is empty")
  expect_not_contain out "failed"
}

test "stops on a high-risk plan" {
  mock prompt "{\"steps\": [\"rewrite billing\"], \"risk\": \"high\"}"
  const out = s.main("Rewrite billing") allow_failure
  expect_contain out "high risk"
}
```

A mock answer is checked against the same type as a real one. If a mock is missing a field of `Plan`, the test fails, so the tests can't drift from the pipeline.

## Grow the pipeline

- **More stages.** Add a triage stage before planning, or a stage that writes the pull request description. Each stage is a def with a typed result.
- **Different agents per stage.** A `config { agent.backend = … }` block inside a def gives that stage its own backend or model.
- **More listeners.** List more defs on a channel (`channel shipped -> announce, update_changelog`) to react to the same event.
- **Other entry points.** The same file can run as tools for your coding agent ([MCP](mcp.md)) or as an HTTP API ([AI backends](use-case-ai-backends.md)).

## Go further

- [Inbox and dispatch](inbox.md) explains how channels deliver messages.
- [Run work concurrently](async.md) covers `async` and how handles are joined.
- [Type declarations](language.md#type-declarations) covers records, enums, and optional fields.
- [Coding loops](use-case-coding-loops.md) shows the check-and-fix loop that each build step uses.
- The [Agent Skill](jaiph-skill.md) teaches your coding agent to write pipelines like this one.
