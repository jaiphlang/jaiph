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

## Parse usage reset times that carry a date ("resets Dec 14 at 9:50pm")

Superseded, not to be implemented: Jaiph does not detect usage limits or parse reset times (see "Remove jaiph usage and GET /usage from Jaiph"). Reset times are read by the stdlib usage.jh (task "Add usage.jh to the jaiphlang stdlib").

## Report per-model weekly quota in jaiph usage

Superseded, not to be implemented: reading plan usage moves out of Jaiph into Jaiph Factory (`flows/lib/usage.jh`), and the task "Remove jaiph usage and GET /usage from Jaiph" removes the command. Per-model weekly figures are read in the factory's usage.jh.

## Keep the record type of a match whose arms produce records #dev-ready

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
