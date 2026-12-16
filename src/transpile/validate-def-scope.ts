import type { Def, StepDef, Expr } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { errorAt, expandType, expandErrorMessage } from "../type-world";
import type { LiteralTypeCtx } from "./validate-literal";
import { validatePromptDefBody } from "./validate-prompt-def";
import { defReturnRecordType, returnsType, scriptReturnsType, validateScriptReturns } from "./validate-types";
import { constRecordType, isBooleanType, optionalUseMessage, resolveForSource, resolveSourceInfo, wholeInterpolationPath } from "./validate-field-path";
import { checkFoldInit, checkFoldReturn, expandFoldAccType, foldElementType, rejectAsyncInFold } from "./validate-fold";
import { checkParamDefault } from "./validate-param-default";
import { validateDefConfig } from "./validate-config";
import { annotationName, checkTypedReturn, checkUntypedScalarReturn, constLiteralType, matchRecordType, unwrapOptional } from "./validate-const-type";
// Re-exported so `validate.ts` reaches it through an already-imported module (fan-out cap).
export { moduleConstTypes } from "./validate-const-type";
import {
  DEF_SCOPE,
  localDeclName,
  localSymFromDecl,
  refCtxWithLocals,
  validateStep,
  type LocalSym,
  type ValidatorCtx,
} from "./validate-step";

// The single recursive, block-scoped descent that validates one def's step
// tree. Split out of `validate.ts` so that file stays a thin orchestrator (and
// under the agent-analyzability line cap); this is the only recursive helper
// walking `StepDef[]` in the validator. Each `if` / `else` / `for` / `catch` /
// `recover` body is its own lexical scope: a nested `script` / `def` / `prompt`
// / `const` / capture / iterator is visible only inside the body that declares
// it and only after its declaration, and may shadow an enclosing binding for
// the rest of that body. This replaces the old flat-list walk, which hoisted
// every in-branch declaration to the whole def and so accepted a `run` /
// `${…}` after a branch that would be undefined when the branch was not taken.

/**
 * Per-module immutable context handed to {@link validateDef}. `baseCtx` is a
 * {@link ValidatorCtx} minus the fields that vary per step / per lexical scope.
 * `moduleScripts` is the module-level script set — a nested decl may shadow one,
 * a `const` / capture may not. `resolvePromptReturnType` resolves a
 * module-level named prompt's `returns` record type (nested prompts resolve from
 * the scope first).
 */
export type BaseDefCtx = Omit<
  ValidatorCtx,
  "scope" | "knownVars" | "recordTypes" | "forwardConsts" | "recoverBindings"
>;

export interface DefScopeModuleCtx {
  baseCtx: BaseDefCtx;
  moduleScripts: Set<string>;
  /** Module-level record / array literal consts (name → type), visible in every def. */
  moduleConstTypes: Map<string, TypeExpr>;
  resolvePromptReturnType: (ref: string) => TypeExpr | undefined;
  resolveScriptReturnType: (ref: string) => TypeExpr | undefined;
  resolveDefReturnType: (ref: string) => TypeExpr | undefined;
  /** The definite type a `: T?` def returns (optional values), else `undefined`. */
  resolveDefReturnOptional: (ref: string) => TypeExpr | undefined;
}

/**
 * One lexical block scope. A def body is the root scope; each `if` / `else` /
 * `for` / `catch` / `recover` body is a child. Every field holds only what THIS
 * scope introduced so far (sequential); the "visible at a step" set is the union
 * up the parent chain, with an inner scope shadowing an ancestor.
 */
interface LexScope {
  parent?: LexScope;
  /** Identifiers declared so far in this scope: `const`s, captures, iterators, seeded params/env. */
  vars: Set<string>;
  /** Nested `script` / `def` / `prompt` decls declared so far in this scope. */
  locals: Map<string, LocalSym>;
  /** Record-typed bindings (name → resolved record/array type) declared so far in this scope. */
  recordTypes: Map<string, TypeExpr>;
  /** Optional-valued bindings (name → definite type `T`, optional values) declared so far. */
  optionalTypes: Map<string, TypeExpr>;
  /** Definite `number`-typed names declared so far (valid as an array `[index]`). */
  numberVars: Set<string>;
  /** Rebind-conflict bindings introduced in this scope (params, consts, captures, decls, iterators). */
  bindings: Map<string, { kind: string; line: number }>;
  /** `const`s declared later in this scope, not yet reached (forward-reference set). */
  pending: Set<string>;
}

/**
 * How a `return` is checked in the current body: the enclosing def's declared
 * return type by default, or the accumulator type `T` inside a `fold` body. Both
 * the typed-return check and the definite-return requirement follow it.
 */
type ReturnCheck = (s: Extract<StepDef, { type: "return" }>, scope: LexScope) => void;

function childScope(parent: LexScope): LexScope {
  return {
    parent,
    vars: new Set(),
    locals: new Map(),
    recordTypes: new Map(),
    optionalTypes: new Map(),
    numberVars: new Set(),
    bindings: new Map(),
    pending: new Set(),
  };
}

/** Union of a set-valued field up the scope chain. */
function flatVars(scope: LexScope): Set<string> {
  const out = new Set<string>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const v of c.vars) out.add(v);
  }
  return out;
}

function flatPending(scope: LexScope): Set<string> {
  const out = new Set<string>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const v of c.pending) out.add(v);
  }
  return out;
}

/** Merge a map-valued field up the chain, inner scope (leaf) winning on a name clash. */
function flatLocals(scope: LexScope): Map<string, LocalSym> {
  const out = new Map<string, LocalSym>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const [k, v] of c.locals) if (!out.has(k)) out.set(k, v);
  }
  return out;
}

/** Merge a type map up the chain (`recordTypes` / `optionalTypes`), inner scope winning on a name clash. */
function flatTypes(scope: LexScope, key: "recordTypes" | "optionalTypes"): Map<string, TypeExpr> {
  const out = new Map<string, TypeExpr>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const [k, v] of c[key]) if (!out.has(k)) out.set(k, v);
  }
  return out;
}

const flatRecordTypes = (scope: LexScope): Map<string, TypeExpr> => flatTypes(scope, "recordTypes");
const flatOptionalTypes = (scope: LexScope): Map<string, TypeExpr> => flatTypes(scope, "optionalTypes");

function flatNumberVars(scope: LexScope): Set<string> {
  const out = new Set<string>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const v of c.numberVars) out.add(v);
  }
  return out;
}

/** True when `t` is the definite `number` scalar (not optional) — a valid index name. */
function isDefiniteNumber(t: TypeExpr | undefined): boolean {
  return t?.kind === "scalar" && t.type === "number";
}

/**
 * Give `name` the static type `t` when it is a record, array, number, or boolean:
 * it joins `recordTypes` (a string stays the untracked default), and a `number`
 * is also a valid index name. The runtime binds the same values typed, so
 * `{ n: name }` is `{"n":3}` exactly when the compiler types `name` a number.
 */
function bindTypedValue(sc: LexScope, name: string, t: TypeExpr | undefined): void {
  if (t === undefined) return;
  if (t.kind === "record" || t.kind === "array" || (t.kind === "scalar" && t.type !== "string")) sc.recordTypes.set(name, t);
  if (isDefiniteNumber(t)) sc.numberVars.add(name);
}

function bindingInChain(scope: LexScope, name: string): boolean {
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    if (c.bindings.has(name)) return true;
  }
  return false;
}

/**
 * Validate one def (top-level or nested) as its own lexical root scope. Nested
 * defs recurse with the enclosing visible identifiers (closure over params /
 * `const`s declared before the nested `def`) and the visible nested decls.
 */
export function validateDef(
  def: Def,
  mod: DefScopeModuleCtx,
  inheritedKnownVars: Set<string>,
  inheritedLocals: Map<string, LocalSym>,
  /** A `*.test.jh` block: a `const` from an optional path must coalesce (`?? <default>`). */
  definiteConsts = false,
  /** A nested def's view of the enclosing names' types, snapshot at the `def` line (the runtime binds them typed). */
  inheritedTypes?: Pick<LexScope, "recordTypes" | "optionalTypes" | "numberVars">,
  /** A `mock def` body carries its real def's types pre-expanded; this keeps the real return type's name in messages. */
  returnTypeLabel?: string,
): void {
  const { baseCtx, moduleScripts, moduleConstTypes, resolvePromptReturnType, resolveScriptReturnType, resolveDefReturnType, resolveDefReturnOptional } = mod;
  const diag = baseCtx.diag;
  const filePath = baseCtx.ast.filePath;
  const typeWorld = baseCtx.typeWorld;

  // The def's declared return type, expanded (`def name(): T`). An unresolvable
  // type ref is reported here and leaves `returnTarget` undefined, which disables
  // the per-return and definite-return checks so one error is not two.
  let returnTarget: TypeExpr | undefined;
  let returnTypeName = "";
  const returnSlot = def.returnType !== undefined ? unwrapOptional(def.returnType) : undefined;
  if (returnSlot !== undefined) {
    returnTypeName = returnTypeLabel ?? annotationName(returnSlot.type);
    const expanded = expandType(returnSlot.type, filePath, typeWorld);
    if (!expanded.ok) {
      const at = errorAt(expanded.error).at ?? def.loc;
      diag.capture(() => diag.error(filePath, at.line, at.col, "E_VALIDATE", expandErrorMessage(expanded.error, returnTypeName)));
    } else {
      returnTarget = expanded.type;
    }
  }

  // Non-throwing rebind report: record the diagnostic but keep validating, so a
  // rebind never suppresses the rest of the def and the collector sees the full
  // set. `allowModuleShadow` skips the module-script collision (a nested decl
  // may shadow one; a `const` / capture may not).
  const checkBinding = (
    scope: LexScope,
    name: string,
    kind: string,
    loc: { line: number; col: number },
    allowModuleShadow: boolean,
  ): void => {
    const prev = scope.bindings.get(name);
    if (prev) {
      diag.add({
        file: filePath,
        line: loc.line,
        col: loc.col,
        code: "E_VALIDATE",
        message: `cannot rebind immutable name "${name}"; already bound as ${prev.kind} at ${filePath}:${prev.line}`,
        fatal: false,
      });
    } else if (!allowModuleShadow && moduleScripts.has(name)) {
      diag.add({
        file: filePath,
        line: loc.line,
        col: loc.col,
        code: "E_VALIDATE",
        message: `cannot rebind immutable name "${name}"; already bound as script in this module`,
        fatal: false,
      });
    }
    scope.bindings.set(name, { kind, line: loc.line });
  };

  const stepCtx = (scope: LexScope, recoverBindings: Set<string> | undefined): ValidatorCtx => {
    const refCtx = refCtxWithLocals(baseCtx.refCtx, flatLocals(scope));
    return {
      ...baseCtx,
      scope: DEF_SCOPE,
      knownVars: flatVars(scope),
      recordTypes: flatRecordTypes(scope),
      optionalTypes: flatOptionalTypes(scope),
      numberVars: flatNumberVars(scope),
      resolveCallType: (ref) => callRecordType(ref, scope),
      resolvePromptType: (e) => promptRecordType(e, scope),
      forwardConsts: flatPending(scope),
      refCtx,
      localScripts: refCtx.localScripts,
      localDefs: refCtx.localDefs,
      recoverBindings,
    };
  };

  // The resolved record type of a prompt expr, for deep field access / enum
  // checks: a nested named prompt resolves from the visible scope first (so a
  // `returns` prompt declared inside a branch is typed only there), then the
  // module-level resolver; an inline prompt carries its own `returns` type.
  // A prompt without `returns` is untyped (`undefined`).
  const promptRecordType = (
    expr: Extract<Expr, { kind: "prompt" }>,
    scope: LexScope,
  ): TypeExpr | undefined => {
    if (expr.name !== undefined) {
      const local = flatLocals(scope).get(expr.name);
      if (local?.kind === "prompt") return returnsType(local.prompt, filePath, typeWorld);
      return resolvePromptReturnType(expr.name);
    }
    return returnsType(expr, filePath, typeWorld);
  };

  // The resolved record type of a `const c = load()` / `async load()` call to a
  // typed script or typed def: a nested script / def resolves from the visible
  // scope (so a `returns` script or `: T` def declared inside a branch types
  // `c.field` only there), then the module-level / imported resolvers. A prompt
  // local shadowing the name, or an untyped script / def, is `undefined` (its
  // result stays a string).
  const callRecordType = (ref: string, scope: LexScope): TypeExpr | undefined => {
    const local = flatLocals(scope).get(ref);
    if (local) {
      if (local.kind === "script") return scriptReturnsType(local.script, filePath, typeWorld);
      if (local.kind === "def") return defReturnRecordType(local.def.returnType, filePath, typeWorld);
      return undefined;
    }
    return resolveScriptReturnType(ref) ?? resolveDefReturnType(ref);
  };

  // The definite type a `: T?` def call yields (optional values): a nested def
  // resolves from the visible scope, then the module-level / imported resolver.
  const callReturnOptional = (ref: string, scope: LexScope): TypeExpr | undefined => {
    const local = flatLocals(scope).get(ref);
    if (local) {
      if (local.kind === "def" && local.def.returnType?.kind === "optional") {
        const exp = expandType(local.def.returnType.type, filePath, typeWorld);
        return exp.ok ? exp.type : undefined;
      }
      return undefined;
    }
    return resolveDefReturnOptional(ref);
  };

  const litCtxFor = (scope: LexScope): LiteralTypeCtx => ({
    recordTypes: flatRecordTypes(scope),
    optionalTypes: flatOptionalTypes(scope),
    resolveCallType: (ref) => callRecordType(ref, scope),
    resolvePromptType: (e) => promptRecordType(e, scope),
  });

  // Default return check: the enclosing def's declared return type (and the
  // bare-optional-return rule). A `fold` body overrides this with its own check
  // against the accumulator type `T`.
  const defReturnCheck: ReturnCheck = (s, scope) => {
    // Returning a bare optional value is only allowed in a `: T?` def; a definite
    // / untyped def needs `return <expr> ?? <default>`.
    if (s.value.kind === "literal" && !returnSlot?.optional) {
      const path = wholeInterpolationPath(s.value.raw);
      if (path !== undefined) {
        const info = resolveSourceInfo(path, { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) });
        if (info.kind === "typed" && info.optional) {
          diag.capture(() => diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", optionalUseMessage(path)));
        }
      }
    }
    // A typed def checks against `T`; an untyped one returns text, so a bare number / boolean needs a type.
    if (returnTarget !== undefined) diag.capture(() => checkTypedReturn(diag, filePath, def.name, returnTypeName, s, returnTarget!, litCtxFor(scope)));
    else if (returnSlot === undefined) diag.capture(() => checkUntypedScalarReturn(diag, filePath, def.name, s));
  };

  const descend = (
    steps: Def["steps"],
    scope: LexScope,
    recoverBindings: Set<string> | undefined,
    returnCheck: ReturnCheck = defReturnCheck,
  ): void => {
    // Forward-reference set for this body: a `const` naming rule / TDZ message
    // needs the not-yet-declared `const`s of the current scope.
    for (const s of steps) if (s.type === "const") scope.pending.add(s.name);

    for (const s of steps) {
      if (s.type === "trivia") continue;

      if (s.type === "const") {
        checkBinding(scope, s.name, "const", s.loc, false);
        // A `const` is visible in its own RHS (self-reference behavior unchanged).
        scope.vars.add(s.name);
        scope.pending.delete(s.name);
        // `const name [: T2] = SOURCE fold (acc: T = …, x) { … }` — validate the
        // fold body / source / init here (it owns an acc / x child scope and a
        // body walk); an unannotated fold binds `name` with the accumulator type.
        if (s.value.kind === "fold") {
          diag.capture(() => {
            const accType = handleFold(s.value as Extract<Expr, { kind: "fold" }>, scope, recoverBindings);
            if (accType !== undefined && s.annotation === undefined) {
              if (accType.kind === "enum") scope.recordTypes.set(s.name, accType);
              else bindTypedValue(scope, s.name, accType);
            }
          });
        }
        if (s.annotation !== undefined || s.value.kind === "record_lit" || s.value.kind === "array_lit" || s.value.kind === "comprehension") {
          // `const r: T = value` (assignability; the binding gets type T) or an
          // unannotated literal / comprehension (its own anonymous type). Wrapped so
          // an `E_VALIDATE` here is collected, not a fatal bailout.
          diag.capture(() => {
            const bound = constLiteralType(diag, filePath, s, litCtxFor(scope), typeWorld);
            if (bound !== undefined) scope.recordTypes.set(s.name, bound);
            // `const n: number = …` is a valid index name (array indexing / length).
            if (isDefiniteNumber(bound)) scope.numberVars.add(s.name);
          });
        } else if (s.value.kind === "match") {
          // `const r = match … { … }` whose arms all produce one record / array type.
          bindTypedValue(scope, s.name, matchRecordType(s.value.match, litCtxFor(scope)));
        } else if (s.value.kind === "prompt") {
          const recType = promptRecordType(s.value, scope);
          if (recType !== undefined) scope.recordTypes.set(s.name, recType);
        } else if (s.value.kind === "call") {
          // `const n = pick_name(r)` of a `: T?` def binds `n` as optional (optional
          // values); otherwise a typed script / def call carries its record type.
          const optType = callReturnOptional(s.value.callee.value, scope);
          if (optType !== undefined) {
            scope.optionalTypes.set(s.name, optType);
          } else {
            bindTypedValue(scope, s.name, callRecordType(s.value.callee.value, scope));
          }
        } else if (s.value.kind === "coalesce") {
          // `const m = r.meta ?? { … }` binds a definite value of the source's type.
          const srcCtx = { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) };
          const info = resolveSourceInfo(s.value.coalesce.source, srcCtx);
          // `const n = xs[0] ?? 0` / `const n = r.count ?? 0` is a number.
          if (info.kind === "typed") bindTypedValue(scope, s.name, info.type);
        } else if (s.value.kind === "literal") {
          // `const r2 = r` / `const f = r.meta`: a whole-string interpolation of a
          // record path carries the record / array type. An optional source
          // (`const name = r.user.name`) binds `name` as optional (optional values).
          const path = wholeInterpolationPath(s.value.raw);
          const srcCtx = { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) };
          const info = path !== undefined ? resolveSourceInfo(path, srcCtx) : undefined;
          if (info?.kind === "typed" && info.optional) {
            if (definiteConsts) diag.capture(() => diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", optionalUseMessage(path!)));
            else scope.optionalTypes.set(s.name, info.type);
          } else {
            const recType = constRecordType(flatRecordTypes(scope), path);
            if (recType !== undefined) scope.recordTypes.set(s.name, recType);
            // `const n = r.count` / `const ok = r.ok` / `const n = xs.length` keeps the
            // number / boolean type (a number is also an index name).
            else if (info?.kind === "typed" && !info.optional) bindTypedValue(scope, s.name, info.type);
          }
        }
        diag.capture(() => validateStep(s, stepCtx(scope, recoverBindings)));
        continue;
      }

      if (s.type === "local_decl") {
        const name = localDeclName(s.decl);
        // A nested decl MAY shadow a module-level script/def/prompt, so the
        // module-script collision check is skipped (unlike a `const`).
        checkBinding(scope, name, s.decl.kind, s.loc, true);
        // A nested def / prompt body closes over the enclosing names visible at
        // this declaration point (an enclosing `catch` / `recover` binding too, as
        // the runtime's snapshot holds it) — snapshot them before registering the decl.
        const inheritedKnownVars = new Set([...flatVars(scope), ...(recoverBindings ?? [])]);
        if (s.decl.kind === "def") {
          // Self-recursion: the def's own name is visible inside its body (but
          // NOT its later siblings, which are added to `scope.locals` only when
          // their own `local_decl` step is reached). A forward `run` to a
          // sibling declared later therefore stays an unknown-local error.
          const selfLocals = flatLocals(scope);
          selfLocals.set(name, localSymFromDecl(s.decl));
          validateDef(s.decl.def, mod, inheritedKnownVars, selfLocals, false, { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope), numberVars: flatNumberVars(scope) });
        } else if (s.decl.kind === "prompt") {
          validatePromptDefBody(diag, filePath, s.decl.prompt, inheritedKnownVars, typeWorld);
        } else if (s.decl.kind === "script") {
          // A nested `script … returns T` validates its returns like a module one.
          const nestedScript = s.decl.script;
          diag.capture(() => validateScriptReturns(diag, nestedScript, filePath, typeWorld));
        }
        // Nested script bodies otherwise need no validation (module scripts don't either).
        scope.locals.set(name, localSymFromDecl(s.decl));
        continue;
      }

      if (s.type === "exec") {
        if (s.captureName) {
          const captureLoc = execBodyLoc(s.body) ?? s.loc;
          checkBinding(scope, s.captureName, "capture", captureLoc, false);
          scope.vars.add(s.captureName);
          if (s.body.kind === "prompt") {
            const recType = promptRecordType(s.body, scope);
            if (recType !== undefined) scope.recordTypes.set(s.captureName, recType);
          } else if (s.body.kind === "call") {
            // `const c = stdin x -> load()` final stage: a typed script result.
            bindTypedValue(scope, s.captureName, callRecordType(s.body.callee.value, scope));
          }
        }
        diag.capture(() => validateStep(s, stepCtx(scope, recoverBindings)));
        if (s.catch) {
          const catchSteps = "single" in s.catch ? [s.catch.single] : s.catch.block;
          // An enclosing `catch` / `recover` binding stays visible in a nested one.
          descend(catchSteps, childScope(scope), new Set([...(recoverBindings ?? []), s.catch.bindings.failure]), returnCheck);
        }
        if (s.recover) {
          const recoverSteps = "single" in s.recover ? [s.recover.single] : s.recover.block;
          descend(recoverSteps, childScope(scope), new Set([...(recoverBindings ?? []), s.recover.bindings.failure]), returnCheck);
        }
        continue;
      }

      if (s.type === "if") {
        // Subject / operand are evaluated in the enclosing scope, before the body.
        diag.capture(() => validateStep(s, stepCtx(scope, recoverBindings)));
        descend(s.body, childScope(scope), recoverBindings, returnCheck);
        if (s.elseBody) descend(s.elseBody, childScope(scope), recoverBindings, returnCheck);
        continue;
      }

      if (s.type === "for_each") {
        // Source var resolves in the enclosing scope; the iterator lives only in
        // the loop body.
        diag.capture(() => validateStep(s, stepCtx(scope, recoverBindings)));
        if (bindingInChain(scope, s.iterVar)) {
          diag.add({
            file: filePath,
            line: s.loc.line,
            col: s.loc.col,
            code: "E_VALIDATE",
            message: `for loop iterator "${s.iterVar}" conflicts with an existing binding`,
            fatal: false,
          });
        }
        const body = childScope(scope);
        body.vars.add(s.iterVar);
        body.bindings.set(s.iterVar, { kind: "loop_iterator", line: s.loc.line });
        // An array source types the iterator with the element type: a record or
        // array element is a record binding (field access / nested `for` checked),
        // and an enum element keeps its enum type for `if` / `match` literal
        // checks. A scalar element stays a plain string binding. A `?? []` coalesce
        // source (optional values) is a definite array of the source's element type.
        const forCtx = { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) };
        let el: TypeExpr | undefined;
        if (s.coalesce) {
          const info = resolveSourceInfo(s.coalesce.source, forCtx);
          if (info.kind === "typed" && info.type.kind === "array") el = info.type.element;
        } else {
          const src = resolveForSource(s.sourceVar, forCtx, flatVars(scope));
          if (src.kind === "array") el = src.element;
        }
        // A `boolean` element binds its type too, so `if x == true` checks; a
        // `number` element (`for n in r.counts`) is also a valid index name.
        if (el?.kind === "enum") body.recordTypes.set(s.iterVar, el);
        else bindTypedValue(body, s.iterVar, el);
        descend(s.body, body, recoverBindings, returnCheck);
        continue;
      }

      // return / send / say
      diag.capture(() => validateStep(s, stepCtx(scope, recoverBindings)));
      if (s.type === "return") {
        // `return SOURCE fold (…) { … }` — validate the fold body first, then check
        // the fold's result (type `T`) against the enclosing return target.
        if (s.value.kind === "fold") {
          diag.capture(() => { handleFold(s.value as Extract<Expr, { kind: "fold" }>, scope, recoverBindings); });
        }
        // The active return check — the def's declared type, or the accumulator
        // type `T` when this `return` sits inside a `fold` body.
        returnCheck(s, scope);
      }
    }
  };

  /**
   * Validate a `fold` value: source element type, accumulator type `T` (rejecting
   * `T?`), the starting value against `T`, no `async` in the body, and the body's
   * own `return`-against-`T` and definite-return rules. Descends the body in a
   * child scope binding `acc: T` and `x: <element>` as fresh immutable bindings
   * (invisible after the fold). Returns the expanded `T`, for the `const` binding.
   */
  const handleFold = (
    fold: Extract<Expr, { kind: "fold" }>,
    scope: LexScope,
    recoverBindings: Set<string> | undefined,
  ): TypeExpr | undefined => {
    const ctx = stepCtx(scope, recoverBindings);
    const elemType = foldElementType(fold, ctx);
    const accType = expandFoldAccType(fold, ctx);
    if (accType !== undefined) checkFoldInit(fold, accType, ctx);
    rejectAsyncInFold(fold, ctx);

    const body = childScope(scope);
    bindFoldVar(body, fold.accName, accType, fold.loc);
    bindFoldVar(body, fold.elemName, elemType, fold.loc);

    const foldReturnCheck: ReturnCheck = (s, sc) => {
      if (accType !== undefined) diag.capture(() => checkFoldReturn(diag, filePath, s, accType, litCtxFor(sc)));
    };
    descend(fold.body, body, recoverBindings, foldReturnCheck);
    if (!definitelyReturns(fold.body)) {
      diag.capture(() =>
        diag.error(filePath, fold.loc.line, fold.loc.col, "E_VALIDATE", "fold body must return the next accumulator on every path"),
      );
    }
    return accType;
  };

  /** Bind a fold's `acc` / `x` into its body scope (vars + rebind map + record / number type). */
  const bindFoldVar = (sc: LexScope, name: string, type: TypeExpr | undefined, loc: { line: number; col: number }): void => {
    checkBinding(sc, name, "fold binding", loc, false);
    sc.vars.add(name);
    if (type?.kind === "enum") sc.recordTypes.set(name, type);
    else bindTypedValue(sc, name, type);
  };

  // Every typed parameter gets its declared static type inside the def. Expand each
  // annotation against this module; an unresolvable type ref is reported once at the
  // def line. A non-optional parameter seeds the scope's definite-type map so a bare
  // use carries its type: `def apply(r: Review)` makes `r.status` checkable, and
  // `def f(n: number)` makes `n` a number (so `const m: number = n` is assignable).
  // An optional parameter (`def greet(name: string?)`) is a `T?` source instead: its
  // definite type seeds `optionalTypes` (any kind), so a bare use in the body needs
  // `??` and the optional-value helpers treat it exactly like an optional capture.
  // Module record / array consts are record bindings in every def, unless a
  // parameter of the same name shadows them.
  const notParam = (e: [string, unknown] | string): boolean => !def.params.includes(typeof e === "string" ? e : e[0]);
  const paramRecordTypes = new Map([...moduleConstTypes, ...(inheritedTypes?.recordTypes ?? [])].filter(notParam));
  const paramOptionalTypes = new Map([...(inheritedTypes?.optionalTypes ?? [])].filter(notParam));
  const paramNumberVars = new Set([...(inheritedTypes?.numberVars ?? [])].filter(notParam));
  for (const [p, slot] of Object.entries(def.paramTypes ?? {})) {
    const { type: t, optional } = unwrapOptional(slot);
    const expanded = expandType(t, filePath, typeWorld);
    if (!expanded.ok) {
      const at = errorAt(expanded.error).at ?? def.loc;
      diag.capture(() => diag.error(filePath, at.line, at.col, "E_VALIDATE", expandErrorMessage(expanded.error, annotationName(t))));
      continue;
    }
    if (optional) {
      paramOptionalTypes.set(p, expanded.type);
    } else {
      paramRecordTypes.set(p, expanded.type);
      // A definite `number` parameter is a valid array `[index]` name.
      if (isDefiniteNumber(expanded.type)) paramNumberVars.add(p);
    }
  }

  const envNames = (baseCtx.ast.envDecls ?? []).map((e) => e.name);
  const root: LexScope = {
    vars: new Set<string>([...inheritedKnownVars, ...envNames, ...def.params]),
    locals: new Map(inheritedLocals),
    recordTypes: paramRecordTypes,
    optionalTypes: paramOptionalTypes,
    numberVars: paramNumberVars,
    bindings: new Map(def.params.map((p) => [p, { kind: "parameter", line: def.loc.line }])),
    pending: new Set(),
  };

  // Parameter defaults (`name: T = default`): each default is read by the shared
  // reader and must be assignable to the parameter's declared type; a bare-name
  // default must resolve to a name visible where the def is declared (a module
  // const / enclosing binding), never one of this def's own parameters.
  if (def.paramDefaults) {
    const knownConsts = new Set<string>([...inheritedKnownVars, ...envNames]);
    const defaultLitCtx = litCtxFor(root);
    for (const [p, d] of Object.entries(def.paramDefaults)) {
      const paramType = paramRecordTypes.get(p);
      if (paramType === undefined) continue; // an unresolvable type was already reported
      diag.capture(() => checkParamDefault(diag, filePath, p, d, paramType, knownConsts, defaultLitCtx, def.loc));
    }
  }

  // A def-level `config { }` resolves against the def's root scope: its typed
  // parameters (with field paths), module consts, and enclosing bindings.
  validateDefConfig(def.metadata, def.loc, stepCtx(root, undefined));

  descend(def.steps, root, undefined);

  // Definite return: a typed def whose body can finish without returning is
  // `E_VALIDATE` at the def's line.
  if (returnTarget !== undefined && !definitelyReturns(def.steps)) {
    diag.capture(() =>
      diag.error(
        filePath,
        def.loc.line,
        def.loc.col,
        "E_VALIDATE",
        `def "${def.name}" declares : ${returnTypeName}${returnSlot?.optional ? "?" : ""} but can finish without returning one`,
      ),
    );
  }
}


/**
 * Does a step list definitely return (or `fail`) on every path? True when it
 * contains a top-level `return` or a `fail`, or an `if` with an `else` where both
 * branches definitely return (an `else if` chain nests as the `else` branch's own
 * `if`). Loops and `catch` / `recover` bodies are not counted — they may not run.
 */
function definitelyReturns(steps: StepDef[]): boolean {
  for (const s of steps) {
    if (s.type === "return") return true;
    if (s.type === "say" && s.level === "fail") return true;
    if (s.type === "if" && s.elseBody !== undefined && definitelyReturns(s.body) && definitelyReturns(s.elseBody)) {
      return true;
    }
  }
  return false;
}

/** Best-effort location for an exec body — used to attribute capture-binding errors. */
function execBodyLoc(body: Expr): { line: number; col: number } | undefined {
  if (body.kind === "call") return body.callee.loc;
  if (body.kind === "prompt" || body.kind === "shell") return body.loc;
  if (body.kind === "match") return body.match.loc;
  return undefined;
}
