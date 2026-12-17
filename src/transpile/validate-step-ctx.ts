import type { Diagnostics } from "../diagnostics";
import type { Expr, jaiphModule, StepDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import type { TypeWorld } from "../type-world";
import {
  RUN_TARGET_REF_EXPECT,
  type RefExpectMessages,
  type RefResolutionContext,
} from "./validate-ref-resolution";

// Shared validator context + scope tables. Kept in a dependency-free-ish leaf so
// the step dispatcher (`validate-step.ts`), the expression validators
// (`validate-expr.ts`), and the shared helpers (`validate-step-helpers.ts`) can
// all reference these shapes without an import cycle.

export interface Scope {
  kind: "def";
  /** Step types allowed in this scope — single set-lookup gate at the visitor entry. */
  allowSteps: Set<StepDef["type"]>;
  /** Per-step-type message used when a step is rejected by `allowSteps`. */
  disallowStepMessages: Partial<Record<StepDef["type"], string>>;
  /** Ref expectation for `run ref(...)` callees. */
  runRefExpect: RefExpectMessages;
  /** Collect typed prompt schemas from `const x = prompt … returns`. */
  withPromptSchemas: boolean;
}

export const DEF_SCOPE: Scope = {
  kind: "def",
  allowSteps: new Set([
    "trivia",
    "local_decl",
    "send",
    "say",
    "return",
    "const",
    "exec",
    "if",
    "for_each",
  ]),
  disallowStepMessages: {},
  runRefExpect: RUN_TARGET_REF_EXPECT,
  withPromptSchemas: true,
};

export interface ValidatorCtx {
  diag: Diagnostics;
  ast: jaiphModule;
  refCtx: RefResolutionContext;
  scope: Scope;
  knownVars: Set<string>;
  /**
   * Static type per record-valued binding: a typed prompt capture, `const r2 =
   * r`, or a required record / array field binding. The fully-resolved
   * `TypeExpr` (type references expanded) drives deep field access, enum-literal
   * checks, and whole-record-subject errors. A name absent from the map is
   * string-typed. This replaces the former flat "typed prompt captures"
   * bookkeeping.
   */
  recordTypes: Map<string, TypeExpr>;
  /**
   * Optional-valued bindings (`T?`, optional values): a `const` bound from an
   * optional source, or a capture from a `: T?` def call. The value is the
   * declared **definite** type `T` (drives `??` result type and default
   * assignability). A name here is optional; a bare use needs `??`. A name is in
   * at most one of `recordTypes` / `optionalTypes`. May be absent for callers that
   * do not track optionality (treated as empty).
   */
  optionalTypes?: Map<string, TypeExpr>;
  /**
   * Names statically known to be `number`-typed, so they are valid as an array
   * `[index]` (array indexing and length). A `number` parameter, a `const` bound
   * from a definite `number` leaf or an `xs.length`, or a `for` iterator over a
   * `[number]` array lands here. A name not here used as an index is `E_VALIDATE`.
   * May be absent for callers that do not track it (treated as empty).
   */
  numberVars?: Set<string>;
  /**
   * Resolve a call ref's record / array result type (a typed `script … returns T`
   * or `def … : T`), for inferring a typed call argument's static type (typed
   * records 7/11). Set only in a def scope; absent elsewhere. The two resolvers
   * plus `recordTypes` form the `LiteralTypeCtx` the argument checker uses.
   */
  resolveCallType?: (ref: string) => TypeExpr | undefined;
  /** Resolve a prompt expr's record result type (a `returns T` prompt), as above. */
  resolvePromptType?: (expr: Extract<Expr, { kind: "prompt" }>) => TypeExpr | undefined;
  /**
   * `const`s declared later in the current def than the step being validated.
   * A bare `if`/`match` subject naming one of these is a use-before-declaration
   * (E_VALIDATE). Absent for callers that do not track sequential visibility.
   */
  forwardConsts?: Set<string>;
  /**
   * Where a name visible at this step is bound (scope chain, enclosing def, module
   * top level), for the no-shadowing check of an expression-level binding (a
   * comprehension variable). Set only in a def scope.
   */
  bindingOf?: (name: string) => Binding | undefined;
  recoverBindings: Set<string> | undefined;
  localChannels: Set<string>;
  localScripts: Set<string>;
  localDefs: Set<string>;
  importsByAlias: Map<string, string>;
  importedAstCache: Map<string, jaiphModule>;
  /** Flattened named-type view of the module graph (local + imported-exported types). */
  typeWorld: TypeWorld;
}

/** A name's binding site: what bound it and on which line of this file. */
export interface Binding {
  kind: string;
  line: number;
}

/** The one name-collision message for every binding form: a visible name is never bound again. */
export function nameCollisionMessage(name: string, prev: Binding, filePath: string): string {
  return `name "${name}" is already bound as ${prev.kind} at ${filePath}:${prev.line}; pick another name`;
}

/** Which step introduced an expression — selects the string-content rules. */
export type ExprLabel = "const" | "return" | "send" | "exec";
