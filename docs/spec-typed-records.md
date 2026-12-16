---
title: "Spec: Typed Records"
permalink: /spec-typed-records
diataxis: explanation
redirect_from:
  - /spec-typed-records.md
---

# The typed record model

Jaiph records are structured values with a declared shape, such as a review with a status and a list of changes. The compiler checks every use of a record inside a program, and the runtime checks a record only where data comes in from outside: an agent's reply, a script's output, or an argument to the entry def. A string is always a string, and a `number` or `boolean` keeps its type when it is bound to a name or copied (see [Value types](language.md#value-types)). No step turns text into a record, number, or boolean on its own, so every place a shape can fail at runtime is visible in the source.

This page explains why the model is shaped that way. For the syntax and the exact rules, see [Type declarations](language.md#type-declarations), [Record literals](language.md#record-literals), and [Value types](language.md#value-types) in the language reference.

## Two zones

A program has two zones, with a hard border between them.

**Inside the program, types are static.** Reading a field, passing a record to a def, returning it, sending it on a channel, and comparing an enum field to a literal are all checked when the program compiles. A program that compiles cannot read a field that does not exist, and it cannot compare an enum field to a value outside its allowed literals.

**At the border, data from outside is checked when it arrives.** An agent can reply with anything, and a script can print anything, so their output is checked when the prompt or script finishes. A mismatch fails that step like any other failure, so `catch` and `recover` handle it.

```jaiph
type Change = { path: string, note: string? }
type Review = {
  status: "approve" | "reject" | "unsure",
  changes: [Change],
}

prompt review_diff(diff) = "Review this diff: ${diff}" returns Review

def review(diff): Review {
  const r = prompt review_diff(diff)
  return r
}

def apply(r: Review) {
  if r.status == "approve" {
    log "approved: ${r.changes}"
  }
  for c in r.changes {
    log "changed ${c.path}"
  }
}

export def main(diff) {
  const r = review(diff)
  apply(r)
}
```

The prompt's reply is checked once, when it arrives. After that, `return r`, the call `apply(r)`, the comparison with `"approve"`, and the field reads in the loop are all checked by the compiler.

## Where records come from

A record comes from one of three places, and nowhere else.

1. **A literal in the program.** `const r = { status: "approve", changes: [] }`. The compiler checks its shape against the type it is used as. A field can also hold a call or a prompt, and its value then has that call's type, which makes fan-out code read naturally:

   ```jaiph
   type Verdict = { ok: boolean }

   script lint = 'printf "%s" "{\"ok\":true}"' returns Verdict

   def check(file) {
     const results = {
       lint: lint(),
       summary: prompt "Summarise ${file}" returns { text: string },
       file: file,
     }
     log "${results}"
   }
   ```

2. **A prompt or script that declares what it returns.** `prompt … returns T` and `script … returns T` put the type on the declaration, so every call gets a typed value. A prompt's `returns` also tells the agent the shape it must reply with. A script's output is held to a stricter rule: its trimmed stdout must be exactly one JSON value, because a script, unlike an agent, should not wrap its JSON in prose. See [Typed script results](language.md#typed-script-results).

3. **A typed parameter of the entry def.** `jaiph run`, `serve`, and MCP pass arguments as text. When the entry def declares `r: Review`, the runtime parses that argument before the first step runs, and a bad argument stops the run without running any step. See [Typed parameters](language.md#typed-parameters).

## Why there is no conversion operator

An earlier draft had an `as T` operator that converted any string into a record at runtime. It was dropped, because it would have made every string a possible record, and a program could fail at any line that used it.

Without it, the rule is short. Text from outside becomes a record only where the outside work is declared (`returns` on a prompt or script) or where the program is entered (typed entry parameters). Records made inside the program are literals, which the compiler checks. If you hold JSON in a string and need it as a record, the string came from somewhere: declare `returns` on the prompt or script that produced it.

`returns` sits on the declaration rather than on each call for the same reason. The declaration is the one place that knows what the outside work prints, and putting the type there gives it to every caller.

## Why optionals read through a default

An optional value has type `T?`, and it is read to a definite `T` by supplying a default at the use site, as in `r.verdict ?? "pass"`. The default sits at the use site on purpose, rather than being a null value or a narrowing rule where the compiler would track that a prior `if` proved a field present. A use-site default makes absence explicit at every read, so a missing field is never read as if it held a value, and there is no null to forget to check. The read keeps the source's **declared** type — `r.verdict ?? "pass"` is still the enum, not the string literal of the default — so a read never loses the field's own type. The default also composes with map-semantics field paths: `r.user.name` stays `string?` when any segment along the way is optional, and one `?? <default>` at the end turns the whole path definite, with no per-segment `.?` operator or special narrowing. For the syntax and the exact error cases, see [Optional values](language.md#optional-values); the full design record is in the repository at `design/2026-12-05-typed-records.md`.

## Leaving the program

Going from a record to text cannot fail, so it happens on its own. Wherever a string is expected (`${r}` in a string, a script argument, `stdin`, a `send` on an untyped channel, a string parameter, artifacts, the run log) a record becomes **canonical JSON**. Canonical JSON is compact, keeps keys in the order the type declares them, leaves out absent optional fields, and drops keys the type does not know. Two runs that read the same data print the same bytes, which keeps logs, diffs, and test assertions stable.

## Types match by shape

Two types are compatible when their shapes match, not when their names match. A record must have every required field of the type it is used as, and no field the type lacks. A string literal such as `"approve"` fits both `string` and any enum that lists it, so an unannotated literal can still be passed where a field is an enum. Matching by shape is what lets named types, imported types, inline types, and literals all work together without conversions.

## One type grammar

A type is written the same way everywhere: in a `type` declaration, on a def parameter or return, on a `const`, on a `fold` accumulator, on a channel, and after `returns`. So `returns { status: "approve" | "reject" }` reads exactly like `type R = { status: "approve" | "reject" }`, and an inline type can be moved into a named one without rewriting it. There is one way to write a type, so there is one parser, one printer, and one place for each error message, and a type error points at the token that caused it.

Optionality is part of the type. `T?` means the same thing on a record field, a parameter, a def return, and a fold accumulator, and positions that cannot be optional reject it the same way everywhere. Names follow the same idea: `string`, `number`, and `boolean` are keywords, and every other name refers to a declared type and is checked against the declarations in scope, not guessed from its spelling. The exact grammar is in [Grammar — `prompt`](grammar.md#prompt).

## What is deliberately missing

- **Turning text into a record in the program.** There is no `as` and no parse function. See [Why there is no conversion operator](#why-there-is-no-conversion-operator).
- **Changing a record.** There is no field assignment, spread, or arithmetic. A record is a value; to change a field, write a new literal.
- **Concurrent literal fields.** The fields of a literal run one at a time, in source order. Running them concurrently with `async` is a possible later addition.
- **Formatter-added types.** `jaiph format` lays out type syntax but never adds, removes, or infers a type annotation, because an annotation changes what later edits are allowed to do.

The design record, including the alternatives that were considered and rejected, is in the repository at `design/2026-12-05-typed-records.md`.
