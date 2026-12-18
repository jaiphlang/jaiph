import type { TypeExpr } from "./prompt-schema";

export interface SourceLoc {
  line: number;
  col: number;
}

/**
 * Top-level `[export] type Name = <type_expr>` declaration. `type` is the shared
 * type grammar (`src/prompt-schema.ts`); a `type_ref` inside it is resolved by
 * the validator against local and imported-exported types. Type declarations are
 * not graph nodes and emit no scripts.
 */
export interface TypeDeclDef {
  name: string;
  type: TypeExpr;
  loc: SourceLoc;
  comments?: string[];
}

export interface ImportDef {
  path: string;
  alias: string;
  loc: SourceLoc;
}

/** `import script "<path>" as <name> [use KEY …] [returns T]` — binds an external script file as a local script symbol. */
export interface ScriptImportDef {
  /** Relative path to the script file (as written in source). */
  path: string;
  /** Bound script name. */
  alias: string;
  /**
   * Host env keys this script's spawns request (`use GITHUB_TOKEN NPM_TOKEN`).
   * A key reaches the subprocess only when the operator also granted it with
   * `--env KEY[=VALUE]`; script env is otherwise sterile (env-allowlist.ts).
   */
  use?: string[];
  /** The `env { … }` clause: pass-through keys and child-env bindings (see {@link EnvEntry}). */
  env?: EnvEntry[];
  /** Optional `returns <type_expr>` (same rules as a named script's `returns`). */
  returns?: TypeExpr;
  loc: SourceLoc;
}

/**
 * A reference inside an `env { }` binding: a grant read (`host.KEY`,
 * `${host.KEY}`), or a const path (`db.host`, `module.name`, `${db.host}`).
 */
export type EnvRef = { host: string } | { path: string[] };

/**
 * One `env { … }` entry on a script, `import script`, or named prompt. A bare
 * `KEY` is a pass-through (`--env KEY` grants it, the child sees `KEY`). A
 * binding `NAME: value` sets `NAME` in the child's environment only: `ref` is an
 * unquoted path, `parts` a double-quoted string (literal text and `${…}` refs)
 * with `raw` its source text.
 */
export interface EnvEntry {
  name: string;
  value?: { ref: EnvRef } | { parts: Array<string | EnvRef>; raw: string };
  loc: SourceLoc;
}

export interface DefRef {
  value: string;
  loc: SourceLoc;
}

/** RHS of `const name = ...` in defs (P10). */
export type MatchPatternDef =
  | { kind: "string_literal"; value: string }
  | { kind: "regex"; source: string }
  /** `true` / `false` — an arm for a `boolean`-typed subject (validator-enforced). */
  | { kind: "boolean"; value: boolean }
  | { kind: "wildcard" }
  /** `"a" | "b" | /^c/` — matches if any alternand matches. Never contains `wildcard` or nested `alternation` (parser-enforced). */
  | { kind: "alternation"; patterns: MatchPatternDef[] };

/**
 * A match-arm body, classified once by the parser (replaces the former
 * `body: string` that six downstream consumers re-classified with regexes).
 * It reuses the call / literal / variable value shapes used elsewhere:
 *
 * - `fail`: `=> fail "message"` — aborts the workflow with `message` (stored as
 *   the quoted literal, e.g. `"oops"`), the same text a `say level:"fail"` carries.
 * - `call`: `=> ref(args)` / `=> alias.ref(args)` — a managed def/script call.
 *   The validator resolves `callee` and checks arity through the same path as any
 *   other call; the runtime evaluates it through its normal call path.
 * - `var`: `=> name` — a bare in-scope identifier, sugar for returning its value.
 * - `literal`: `=> "..."` / `${...}` / `a.b` / `"""..."""` — `raw` is the source
 *   form (a `"""` block carries `tripleQuoted: true` and an undedented body that
 *   the runtime canonicalizes; the formatter keeps the source shape either way).
 */
export type MatchArmBody =
  | { kind: "fail"; message: string }
  | { kind: "call"; callee: DefRef; args?: Arg[] }
  | { kind: "var"; name: string }
  | { kind: "literal"; raw: string; tripleQuoted?: boolean };

export interface MatchArmDef {
  pattern: MatchPatternDef;
  body: MatchArmBody;
}

export interface MatchExprDef {
  subject: string;
  /**
   * Set when the subject is `subject ?? default` (optional values): a match on an
   * optional field coalesced to a definite value. `coalesce.source` equals
   * `subject`.
   */
  coalesce?: Coalesce;
  arms: MatchArmDef[];
  loc: SourceLoc;
}

/**
 * Single call argument, classified at parse time.
 *
 * - `var`: a bare identifier or bare `IDENT.IDENT` reference
 *   (e.g. `foo(task)` → `{ kind: "var", name: "task" }`;
 *   `foo(result.role)` → `{ kind: "var", name: "result.role" }`).
 *   The validator checks `name` against in-scope bindings (or, for dotted names,
 *   against typed-prompt schemas); the runtime sees `${name}`.
 * - `literal`: any other form (quoted string, nested `run …` /
 *   inline-script call, or illicit unquoted `${…}` which the
 *   validator rejects). Stored verbatim as authored, between the surrounding commas.
 */
export type Arg =
  | { kind: "literal"; raw: string }
  | { kind: "var"; name: string }
  /**
   * A data-only record / array literal passed as a call argument
   * (typed-records 5/11): `foo({ status: "approve", changes: [] })`. Producing
   * fields (calls, prompts) are rejected at parse time; the runtime widens the
   * built value to canonical JSON for the argv element.
   */
  | { kind: "record_lit"; value: Expr }
  /**
   * `<optional source> ?? <default>` passed as a call argument (optional values,
   * breaking): `f(r.verdict ?? "pass")`. Every parameter is a required slot until
   * optional parameters land, so an optional source must be coalesced here.
   */
  | { kind: "coalesce"; coalesce: Coalesce };

/**
 * One expression — used wherever a value can appear:
 * - `const name = <Expr>`
 * - `return <Expr>`
 * - `send <Expr> -> channel`
 * - `log <Expr>` / `logerr <Expr>` / `fail <Expr>`
 * - body of an `exec` step (managed call statement form, where the value is consumed
 *   for its side effects + optional capture)
 *
 * Replaces the prior `ConstRhs` / `SendRhsDef` unions and the placeholder-string
 * `managed:` sidecar on `return` / `log` / `logerr`.
 *
 * Kinds:
 * - `literal`: a string or `$var` / `${var}` form — the raw text as it appears in source
 *   (post-dedent for triple-quoted bodies; the formatter consults trivia for surface form).
 * - `call`: a managed def/script call `ref(args)`. `async` is set when the source said
 *   `run async ref(...)` in capture position.
 * - `inline_script`: an inline-script call (`` 'body'(args) `` or fenced).
 * - `prompt`: a prompt body. `raw` carries the JSON-quoted prompt text (or `"${identifier}"`
 *   sugar) for the anonymous / identifier forms. `returns` carries the optional `returns` type
 *   (a record). When `name` is set the expression is a **named-prompt invocation**
 *   (`prompt foo(args)`): the body, `returns`, and `use` keys live on the module-level
 *   `PromptDef` named `foo`; `raw` is empty and `args` carries the call arguments.
 * - `match`: a `match <subject> { ... }` expression evaluated for its value.
 * - `shell`: a raw shell fragment used as a managed substitution on the send RHS.
 * - `bare_ref`: a bare symbol on a send payload (e.g. `send foo -> channel`). Always rejected by the
 *   validator; preserved so the error message can name the symbol.
 * - `record_lit` / `array_lit`: a record literal `{ field: value, … }` / array literal `[ value, … ]`
 *   (typed-records 5/11). Fields / elements are themselves `Expr` values, nested to any depth; a field
 *   may hold a producing value (call / prompt / inline script / match) in a `const` / `return` literal.
 */
export type Expr =
  | { kind: "literal"; raw: string }
  | { kind: "call"; callee: DefRef; args?: Arg[]; async?: boolean }
  | { kind: "inline_script"; lang?: string; body: string; args?: Arg[] }
  | { kind: "prompt"; raw: string; loc: SourceLoc; returns?: TypeExpr; name?: string; args?: Arg[]; async?: boolean }
  | { kind: "match"; match: MatchExprDef }
  | { kind: "shell"; command: string; loc: SourceLoc }
  | { kind: "bare_ref"; ref: DefRef }
  | { kind: "record_lit"; fields: RecordLitField[]; loc: SourceLoc }
  | { kind: "array_lit"; elements: Expr[]; loc: SourceLoc }
  /**
   * A list comprehension `[ <element> for <iterVar> in <source> [ if <filter> ] ]`
   * — the value-producing form of `for` (list comprehensions). It maps an array
   * `source` to `[T]`, where `T` is `element`'s static type, with `iterVar` bound
   * to each element. An optional `filter` (the same condition grammar as `if`)
   * drops elements that fail it. `element` is any value a record-literal field can
   * hold, including `async <call>` / `async prompt …` which fans the elements out
   * concurrently (joined in input order). `sourceVar` / `sourceLoc` / `coalesce`
   * mirror `for_each`: the source is an array value, an optional one coalesced
   * with `?? []`. `loc` is the opening `[`.
   */
  | {
      kind: "comprehension";
      element: Expr;
      iterVar: string;
      sourceVar: string;
      sourceLoc: SourceLoc;
      coalesce?: Coalesce;
      filter?: ComprehensionFilter;
      loc: SourceLoc;
    }
  /**
   * A postfix `fold` over an array: `<source> fold (<acc>: T = <init>, <x>) { body }`
   * — the one form that carries a value from one round to the next while keeping
   * every binding immutable (a comprehension's elements are independent; a script
   * can carry state but cannot call prompts). Valid only as a `const` / `return`
   * value. `sourceVar` / `sourceLoc` / `coalesce` mirror `for_each` / comprehension:
   * the source is an array value, an optional one coalesced with `?? []`. Each
   * round binds `accName` (type `accType`) and `elemName` (the element type) as
   * fresh immutable bindings — `acc` holds `init` in the first round, then the
   * previous round's `return` value — and neither is visible after the fold. The
   * body is a def-like body: a `return` yields the next accumulator (not the
   * enclosing def's return), every path must return, and the returned value must
   * be assignable to `accType`. The fold's value has type `accType`: the last
   * returned accumulator, or `init` for an empty source. An `accType` written
   * `T?` is an `optional` node (E_VALIDATE — the accumulator must be definite). `init` takes the same forms as a `??` default. `loc` is the `fold`
   * keyword.
   */
  | {
      kind: "fold";
      sourceVar: string;
      sourceLoc: SourceLoc;
      coalesce?: Coalesce;
      accName: string;
      accType: TypeExpr;
      init: CoalesceDefault;
      elemName: string;
      body: StepDef[];
      loc: SourceLoc;
    }
  /**
   * `<optional source> ?? <default>` as a whole value (optional values,
   * breaking): `const m = r.meta ?? { owner: "x" }`, `return x ?? ""`,
   * `send p ?? "d" -> ch`, `stdin r.x ?? "d" -> s()`. The definite result has the
   * source's declared type.
   */
  | { kind: "coalesce"; coalesce: Coalesce };

/**
 * An `if` / comprehension-filter operator. `==` / `!=` compare a string or a
 * number, `=~` / `!~` match a regex, and `<` / `<=` / `>` / `>=` order numbers.
 * Arithmetic is not part of the language (compute it in a script).
 */
export type CondOperator = "==" | "!=" | "=~" | "!~" | "<" | "<=" | ">" | ">=";

/**
 * The right-hand operand of an `if` / filter condition: a `"string"` literal, a
 * `/regex/`, a numeric literal (`7`, `0.5`, `-1` — stored verbatim as `raw`), a
 * `number`-typed name / field path (`number_ref`), a call whose return type is
 * `number` (`number_call`, ordering operators only), or a `true` / `false` literal
 * (`boolean`, `==` / `!=` only). Both sides of a numeric comparison must be
 * statically `number`, and a `boolean` operand needs a `boolean` subject
 * (validator-enforced).
 */
export type CondOperand =
  | { kind: "string_literal"; value: string }
  | { kind: "regex"; source: string }
  | { kind: "number"; raw: string }
  | { kind: "number_ref"; path: string }
  | { kind: "number_call"; call: CondCall }
  | { kind: "boolean"; value: boolean };

/**
 * A def or script call inside a condition (`is_src(f)`, `lib.ready()`): a
 * comparison subject or a `number_call` operand. Same argument rules as a call
 * statement. `text` is the call as written (labels / messages); `callee.loc` is
 * where call errors are reported.
 */
export interface CondCall {
  callee: DefRef;
  args?: Arg[];
  text: string;
}

/**
 * One `<subject> <op> <operand>` comparison of an `if` / filter condition. The
 * subject is a name / field path (`subject`), or a call when `call` is set
 * (`subject` then holds the call text). `coalesce` is set for
 * `<subject> ?? <default> <op> <operand>` (optional values); `??` binds tighter
 * than the comparison, so the coalesced value is compared.
 */
export interface CondCompare {
  subject: string;
  call?: CondCall;
  operator: CondOperator;
  operand: CondOperand;
  coalesce?: Coalesce;
}

/**
 * An `if` / `else if` / comprehension-filter condition: comparisons combined with
 * `&&` / `||` (`&&` binds tighter; both short-circuit left to right), `!(…)`
 * negating a parenthesized group, and `( … )` grouping (kept so the formatter
 * round-trips the author's parentheses). A bare comparison has no `kind`; there is
 * no bare-boolean condition (a boolean is compared with `== true`).
 */
export type Condition =
  | CondCompare
  | { kind: "and"; left: Condition; right: Condition }
  | { kind: "or"; left: Condition; right: Condition }
  | { kind: "not"; cond: Condition }
  | { kind: "group"; cond: Condition };

/** The optional `if <condition>` filter of a list comprehension (the `if` grammar, loop variable in scope). */
export type ComprehensionFilter = Condition;

/** One `name: value` field of a record literal (`Expr.record_lit`). */
export interface RecordLitField {
  name: string;
  value: Expr;
  loc: SourceLoc;
}

/**
 * `<optional source> ?? <default>` — turns an optional value (`T?`) into a
 * definite value of type `T` (optional values, breaking). `source` is the
 * optional source: a bare name or a dotted field path (`r.user.name`). The
 * coalesce has the source's declared definite type, not the default's.
 * `opLoc` is the column of `??` (where rule-4/5 errors are reported).
 *
 * Positions: a `coalesce` {@link Expr} (`const` / `return` / `send` / `say` /
 * `stdin`), a `coalesce` {@link Arg} (call arguments), and a `coalesce?` field
 * on `if` / `for_each` / match subjects (whose `subject` / `sourceVar` string is
 * the source). Inside a `${…}` string the coalesce stays raw text, interpreted
 * by the interpolation engine.
 */
export interface Coalesce {
  source: string;
  sourceLoc: SourceLoc;
  opLoc: SourceLoc;
  default: CoalesceDefault;
}

/**
 * The `<default>` of a `??`. A literal (a quoted string keeps its quotes, a
 * number / boolean its text), a bare name of a definite binding, or a record /
 * array data literal. A call, prompt, inline script, nested `??`, or
 * parenthesised form is `E_PARSE` at parse time.
 */
export type CoalesceDefault =
  | { kind: "literal"; raw: string }
  | { kind: "name"; name: string }
  | { kind: "data_lit"; value: Expr };

/**
 * A nested declaration inside a def body (`local_decl` step). Reuses the same
 * `ScriptDef` / `Def` / `PromptDef` shapes as the module level. `export` is
 * rejected at parse time, so there is no exported flag here.
 */
export type LocalDecl =
  | { kind: "script"; script: ScriptDef }
  | { kind: "def"; def: Def }
  | { kind: "prompt"; prompt: PromptDef };

/** Body attached to a `catch` or `recover` clause on an exec step. */
export type CatchBody =
  | { single: StepDef; bindings: { failure: string } }
  | { block: StepDef[]; bindings: { failure: string } };

export interface ChannelDef {
  name: string;
  routes?: DefRef[];
  /**
   * Optional declared payload type (`channel findings: Finding -> …`,
   * typed-records 9/11). `type` is the shared grammar (`src/prompt-schema.ts`);
   * a `type_ref` inside it is resolved by the validator. A `send` to this channel
   * is checked assignable to the type at compile time, and each route target's
   * first parameter must accept it. Absent for an untyped channel (payload widens
   * to canonical JSON, as today).
   */
  payloadType?: TypeExpr;
  loc: SourceLoc;
}

export interface Def {
  name: string;
  /** Named parameters declared on the def definition(`()` means none). */
  params: string[];
  /**
   * Declared parameter types (`def apply(r: Review, note)`, typed-records 7/11),
   * keyed by parameter name; only annotated parameters appear, and an
   * unannotated parameter is `string`. `type` is the shared grammar
   * (`src/prompt-schema.ts`); a `type_ref` inside it is resolved by the validator
   * and, for the entry def, by the runtime. Each argument at a call site is
   * checked assignable to the parameter type, and the entry def parses each typed
   * argument from outside (`jaiph run` / `serve` / `jaiph mcp`) before the first
   * step. A parameter declared optional with a trailing `?` (`def f(x: T?)`,
   * optional parameters) has an `optional` node as its type: it may be omitted
   * when the def is invoked as an entry (`jaiph run` / `serve` / `jaiph mcp`);
   * an omitted one is left unbound. Absent when no parameter is annotated.
   */
  paramTypes?: Record<string, TypeExpr>;
  /**
   * Declared defaults for parameters written `name: T = default` (parameter
   * defaults), keyed by parameter name. The type is required (an untyped
   * `name = x` is `E_PARSE`) and definite (`name: T? = x` is `E_PARSE`); the
   * value takes the same forms as a `??` default / fold starting value and must
   * be assignable to `T`. A defaulted parameter is an optional call slot: a
   * trailing argument may be omitted, and an omitted or absent `T?` argument
   * falls back to the default at the call that binds it (so absence never reaches
   * the body). Absent when no parameter has a default.
   */
  paramDefaults?: Record<string, CoalesceDefault>;
  comments: string[];
  steps: StepDef[];
  /**
   * Optional declared return type (`def name(params): T { … }`, typed-records
   * 6/11). `type` is the shared grammar (`src/prompt-schema.ts`); a `type_ref`
   * inside it is resolved by the validator. Every `return` in the body is checked
   * assignable to it, the body must definitely return, and a call site binds a
   * value of this type. An optional return (`def f(): T?`, optional values) is an
   * `optional` node: the body may `return` a `T?` or a `T`, and a call yields an
   * optional value that the caller must coalesce with `??`. Absent for an untyped
   * def (result is a string, as today).
   */
  returnType?: TypeExpr;
  /** Optional workflow-scoped config (overrides module-level config for steps inside this workflow). */
  metadata?: DefMetadata;
  loc: SourceLoc;
}

export interface ScriptDef {
  name: string;
  comments: string[];
  /** Single string containing the entire script body. */
  body: string;
  /** Fence language tag (e.g. "python3", "node"). Maps to `#!/usr/bin/env <lang>`. */
  lang?: string;
  /**
   * Host env keys this script's spawns request (`use GITHUB_TOKEN NPM_TOKEN`).
   * A key reaches the subprocess only when the operator also granted it with
   * `--env KEY[=VALUE]`; script env is otherwise sterile (env-allowlist.ts).
   */
  use?: string[];
  /** The `env { … }` clause: pass-through keys and child-env bindings (see {@link EnvEntry}). */
  env?: EnvEntry[];
  /**
   * Optional `returns <type_expr>`: a record or a list `[T]`, possibly through a
   * type name. When set, the script's trimmed stdout must be exactly one JSON
   * value matching the type; a call then yields a value of that type rather
   * than a byte stream.
   */
  returns?: TypeExpr;
  loc: SourceLoc;
}

/**
 * Module-level named prompt: `prompt name(params) [use KEY …] = <body> [returns T]`.
 * Shares the module namespace with `script` / `def` / `const` / channels. Invoked with
 * `prompt name(args)` (a `prompt`-kind `Expr` carrying `name` + `args`), never with `run`.
 */
export interface PromptDef {
  name: string;
  /** Named parameters declared on the definition (`()` means none). */
  params: string[];
  /**
   * Declared parameter types, keyed by name. A prompt parameter is otherwise
   * text (untyped); a type appears only on a defaulted parameter
   * (`prompt greet(name: string = "world")`, parameter defaults), where the type
   * is required so the default can be checked. Absent when no parameter carries
   * a default.
   */
  paramTypes?: Record<string, TypeExpr>;
  /**
   * Declared defaults for parameters written `name: T = default` (parameter
   * defaults), keyed by name. Same shape and rules as {@link Def.paramDefaults}.
   * Absent when no parameter has a default.
   */
  paramDefaults?: Record<string, CoalesceDefault>;
  comments: string[];
  /** JSON-quoted prompt body text (same shape as an anonymous prompt `Expr.raw`). */
  raw: string;
  /** Optional `returns <type_expr>`, a record (same rules as a step-level `returns`). */
  returns?: TypeExpr;
  /**
   * Host env keys this prompt's agent subprocess requests (`use GITHUB_TOKEN`).
   * A key reaches the agent only when the operator also granted it with
   * `--env KEY[=VALUE]`, layered on top of `scrubPromptEnv` (env-allowlist.ts).
   */
  use?: string[];
  /** The `env { … }` clause: pass-through keys and child-env bindings (see {@link EnvEntry}). */
  env?: EnvEntry[];
  loc: SourceLoc;
}

/**
 * Eight workflow-step variants — all values that flow through a step live in `Expr`.
 *
 * - `exec`: side-effecting managed call statement (was: `run` /
 *   `run_inline_script` / `prompt` / `shell` step / standalone `match`). The
 *   discriminator now lives inside `body.kind`; `captureName` / `async` /
 *   `catch` / `recover` are step-level attributes.
 * - `const` / `return` / `send`: bind, propagate, or emit an `Expr` value.
 * - `say`: was `log` / `logerr` / `fail`. `level: "fail"` aborts the workflow
 *   with the message; otherwise the message is written to the corresponding
 *   stream.
 * - `if` / `for_each`: control flow (unchanged shape).
 * - `trivia`: formatter-only `comment` / `blank_line` slots — they have no
 *   execution semantics and are skipped by the runtime / validator.
 */
export type StepDef =
  | {
      type: "exec";
      body: Expr;
      /** When set, capture the result into this variable name. */
      captureName?: string;
      /** When set, catch failure and run recovery body once. */
      catch?: CatchBody;
      /** When set, retry with repair loop semantics (try → fail → recover body → retry). */
      recover?: CatchBody;
      /**
       * `run script(args) stdin <expr>`: the evaluated value is written to the
       * child's stdin (UTF-8) instead of argv. Only valid on a `run` of a script
       * (named or inline); rejected on defs, `run async`, and non-script targets.
       * Always a `literal` Expr (the parser normalizes bare/interp forms to a
       * quoted literal); the runtime interpolates it and strips outer quotes.
       * A `stdin` pipeline (`stdin p() -> s1() -> s2()`) instead carries a `call`
       * / `inline_script` producer here plus the intermediate consumer stages in
       * `stages`; `body` is the final consumer stage.
       */
      stdin?: Expr;
      /**
       * `stdin` pipeline: consumer script stages between the producer (`stdin`)
       * and the final stage (`body`), in order. Absent for a plain `stdin
       * <value> -> script()` connect or a single-hop `stdin p() -> script()`.
       * Every stage is a `call` (to a script) or `inline_script`.
       */
      stages?: Expr[];
      loc: SourceLoc;
    }
  | {
      type: "const";
      name: string;
      value: Expr;
      /**
       * `const r: T = value` — the declared type (typed-records 5/11). A
       * compile-time assignability check; the binding then carries this type.
       * `type` is the shared grammar (`src/prompt-schema.ts`); a `type_ref`
       * inside it is resolved by the validator. Absent for an unannotated const.
       */
      annotation?: TypeExpr;
      loc: SourceLoc;
    }
  | {
      type: "return";
      value: Expr;
      loc: SourceLoc;
    }
  | {
      type: "send";
      channel: string;
      value: Expr;
      loc: SourceLoc;
    }
  | {
      type: "say";
      level: "log" | "logerr" | "logwarn" | "fail";
      message: Expr;
      loc: SourceLoc;
    }
  | {
      type: "if";
      /** The condition (`a == "x" && f(y) == true`, …); see {@link Condition}. */
      cond: Condition;
      body: StepDef[];
      /** Optional `else { ... }` branch on `} else {`. */
      elseBody?: StepDef[];
      loc: SourceLoc;
    }
  | {
      /**
       * `for x in <source> { ... }`. `source` must be statically an array (`[T]`):
       * an array field, an array-typed binding or parameter, or a `for` iterator
       * whose element is itself an array. The loop binds each element in order.
       * `sourceVar` is a bare identifier or a dotted field reference (`r.a.b`); a
       * non-array source is rejected by the validator. There is no string/line
       * iteration — a string is always a string. `sourceLoc` is the source token's
       * position (the name after `in`), where the non-array error is reported.
       */
      type: "for_each";
      iterVar: string;
      sourceVar: string;
      sourceLoc: SourceLoc;
      /**
       * Set when the source is `sourceVar ?? default` (optional values): an
       * optional array field iterated with a default. `coalesce.source` equals
       * `sourceVar`; `default` is an array literal (`[]` or `[ … ]`).
       */
      coalesce?: Coalesce;
      body: StepDef[];
      loc: SourceLoc;
    }
  | {
      /**
       * A nested declaration local to the enclosing def: `script` / `def` /
       * named `prompt`. Sequential (not hoisted): the name is visible only in
       * the enclosing def and only after this step. `const` is still a separate
       * `const` step; only script/def/prompt use this variant.
       */
      type: "local_decl";
      decl: LocalDecl;
      loc: SourceLoc;
    }
  | {
      /** Formatter-only: `# comment` line or preserved blank line between steps. */
      type: "trivia";
      kind: "comment" | "blank_line";
      text?: string;
      loc?: SourceLoc;
    };

export interface EnvDeclDef {
  name: string;
  value: string;
  loc: SourceLoc;
  comments?: string[];
  /** True when the source value was written as a double-quoted string (single-line `"..."` or triple-quoted `"""..."""`). False/undefined for bare tokens. The formatter preserves this distinction so a quoted value stays quoted. */
  wasQuoted?: boolean;
  /** Source used a `"""` block (formatter keeps that form). `value` is the text either way: `\"` is already decoded. */
  tripleQuoted?: boolean;
  /**
   * Set when the value is a data-only record / array literal (`const roster: [Tier] = [ … ]`).
   * `value` is then `""`; the binding is a record / array, evaluated once per run.
   */
  literal?: Extract<Expr, { kind: "record_lit" | "array_lit" }>;
  /** The optional `: T` annotation of a record / array literal const (assignability-checked). */
  annotation?: TypeExpr;
}

/** Source order of definitions below imports / config / channels (formatter and round-trip). */
export type TopLevelEmitOrder =
  | { kind: "script"; index: number }
  | { kind: "prompt"; index: number }
  | { kind: "type"; index: number }
  | { kind: "def"; index: number }
  | { kind: "env"; index: number }
  | { kind: "test"; index: number };

export interface jaiphModule {
  filePath: string;
  /** Optional in-file def metadata(agent model, command, run options). */
  metadata?: DefMetadata;
  imports: ImportDef[];
  /** `import script "<path>" as <name>` declarations. */
  scriptImports?: ScriptImportDef[];
  channels: ChannelDef[];
  exports: string[];
  scripts: ScriptDef[];
  /** Module-level named prompts (`prompt name(params) = "…"`). */
  prompts?: PromptDef[];
  /** Module-level type declarations (`type Name = <type_expr>`). */
  types?: TypeDeclDef[];
  defs: Def[];
  /** Top-level variable declarations (`const name = value`). */
  envDecls?: EnvDeclDef[];
  /** Present only when parsing a *.test.jh file. */
  tests?: TestBlockDef[];
}

/** In-file def metadata(replaces config file for V1). */
export interface DefMetadata {
  agent?: {
    model?: string;
    command?: string;
    backend?: "cursor" | "claude" | "codex";
    trustedWorkspace?: string;
    cursorFlags?: string;
    claudeFlags?: string;
  };
  run?: { debug?: boolean; logsDir?: string; recoverLimit?: number; maxAsync?: number };
  module?: { name?: string; version?: string; description?: string };
  /**
   * Source position of each interpolated string value, keyed by config key
   * (`agent.model`): the line and the column of the value's first content
   * character, so the validator can report a `${…}` reference at its column.
   */
  loc?: Record<string, SourceLoc>;
}

/** Step inside a test block. Only present when module is a test file (*.test.jh). */
export type TestStepDef =
  | { type: "comment"; text: string; loc: SourceLoc }
  | { type: "blank_line" }
  /**
   * Literal string binding scoped to the enclosing test block:
   * `const expected = "..."`. The runner seeds test-scope vars with these
   * before mocks are collected, so subsequent `mock prompt <name>` and
   * `expect_* var <name>` references resolve to this value.
   */
  | { type: "test_const"; name: string; value: string; loc: SourceLoc }
  | {
      type: "test_mock_prompt";
      /** Literal response when authored as `mock prompt "..."`. Empty when responseVar is set. */
      response: string;
      /** Identifier when authored as `mock prompt <ident>` referring to a `test_const`. */
      responseVar?: string;
      loc: SourceLoc;
    }
  | {
      type: "test_mock_prompt_block";
      arms: MatchArmDef[];
      /** Block was authored as a compact one-line `{ … }` (formatter keeps it on one line). */
      compact?: boolean;
      loc: SourceLoc;
    }
  | {
      type: "test_run_def";
      captureName?: string;
      defRef: string;
      /** Call arguments, parsed like a call in a def body (`Arg`). */
      args?: Arg[];
      allowFailure?: boolean;
      loc: SourceLoc;
    }
  /**
   * `const name = <capture>.<field path>` or `const name = <path> ?? <default>`:
   * a field read from an earlier binding, typed like the same `const` in a def
   * body. `value` is the `literal` (`"${path}"`) or `coalesce` Expr the def-body
   * const parser produces.
   */
  | { type: "test_read"; name: string; value: Extract<Expr, { kind: "literal" | "coalesce" }>; loc: SourceLoc }
  | {
      type: "test_expect_contain";
      variable: string;
      substring: string;
      /** Set when authored as `expect_contain var <ident>`. */
      substringVar?: string;
      loc: SourceLoc;
    }
  | {
      type: "test_expect_not_contain";
      variable: string;
      substring: string;
      /** Set when authored as `expect_not_contain var <ident>`. */
      substringVar?: string;
      loc: SourceLoc;
    }
  | {
      type: "test_expect_equal";
      variable: string;
      expected: string;
      /** Set when authored as `expect_equal var <ident>`. */
      expectedVar?: string;
      loc: SourceLoc;
    }
  | { type: "test_mock_def"; ref: string; params: string[]; steps: StepDef[]; loc: SourceLoc }
  | { type: "test_mock_script"; ref: string; params: string[]; body: string; loc: SourceLoc };

export interface TestBlockDef {
  description: string;
  steps: TestStepDef[];
  loc: SourceLoc;
}

