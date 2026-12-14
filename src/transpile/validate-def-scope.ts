import type { Def, StepDef, Expr } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { expandType, expandErrorMessage } from "../type-world";
import { checkLiteralAgainst, inferExprType, inferLiteralType, toTypeExpr, type LiteralTypeCtx } from "./validate-literal";
import { validatePromptDefBody } from "./validate-prompt-def";
import { defReturnRecordType, returnsType, validateScriptReturns } from "./validate-types";
import { constRecordType, isBooleanType, optionalUseMessage, resolveForSource, resolveSourceInfo, wholeInterpolationPath } from "./validate-field-path";
import { checkFoldInit, checkFoldReturn, expandFoldAccType, foldElementType, rejectAsyncInFold } from "./validate-fold";
import { checkParamDefault } from "./validate-param-default";
import { validateDefConfig } from "./validate-config";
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

function flatRecordTypes(scope: LexScope): Map<string, TypeExpr> {
  const out = new Map<string, TypeExpr>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const [k, v] of c.recordTypes) if (!out.has(k)) out.set(k, v);
  }
  return out;
}

function flatOptionalTypes(scope: LexScope): Map<string, TypeExpr> {
  const out = new Map<string, TypeExpr>();
  for (let c: LexScope | undefined = scope; c; c = c.parent) {
    for (const [k, v] of c.optionalTypes) if (!out.has(k)) out.set(k, v);
  }
  return out;
}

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
): void {
  const { baseCtx, moduleScripts, resolvePromptReturnType, resolveScriptReturnType, resolveDefReturnType, resolveDefReturnOptional } = mod;
  const diag = baseCtx.diag;
  const filePath = baseCtx.ast.filePath;
  const typeWorld = baseCtx.typeWorld;

  // The def's declared return type, expanded (`def name(): T`). An unresolvable
  // type ref is reported here and leaves `returnTarget` undefined, which disables
  // the per-return and definite-return checks so one error is not two.
  let returnTarget: TypeExpr | undefined;
  let returnTypeName = "";
  if (def.returnType !== undefined) {
    returnTypeName = annotationName(def.returnType);
    const expanded = expandType(def.returnType, filePath, typeWorld);
    if (!expanded.ok) {
      diag.capture(() =>
        diag.error(filePath, def.loc.line, def.loc.col, "E_VALIDATE", expandErrorMessage(expanded.error, returnTypeName)),
      );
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
  // module-level resolver; an inline prompt carries its own `returns` /
  // `returnsRef`. A prompt without `returns` is untyped (`undefined`).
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
      if (local.kind === "script") return returnsType(local.script, filePath, typeWorld);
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
      if (local.kind === "def" && local.def.returnTypeOptional && local.def.returnType !== undefined) {
        const exp = expandType(local.def.returnType, filePath, typeWorld);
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
    if (s.value.kind === "literal" && !def.returnTypeOptional) {
      const path = wholeInterpolationPath(s.value.raw);
      if (path !== undefined) {
        const info = resolveSourceInfo(path, { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) });
        if (info.kind === "typed" && info.optional) {
          diag.capture(() => diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", optionalUseMessage(path)));
        }
      }
    }
    if (returnTarget !== undefined) {
      diag.capture(() => checkTypedReturn(diag, filePath, def.name, returnTypeName, s, returnTarget!, litCtxFor(scope)));
    }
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
              if (accType.kind === "record" || accType.kind === "array" || accType.kind === "enum") {
                scope.recordTypes.set(s.name, accType);
              } else if (isDefiniteNumber(accType)) {
                scope.numberVars.add(s.name);
              }
            }
          });
        }
        const litCtx = (): LiteralTypeCtx => litCtxFor(scope);
        if (s.annotation !== undefined) {
          // `const r: T = value` — assignability check; the binding gets type T.
          // Wrapped so an `E_VALIDATE` here is collected, not a fatal bailout.
          diag.capture(() => {
            const bound = checkAnnotatedConst(diag, filePath, s, litCtx(), typeWorld);
            if (bound !== undefined) scope.recordTypes.set(s.name, bound);
            // `const n: number = …` is a valid index name (array indexing / length).
            if (isDefiniteNumber(bound)) scope.numberVars.add(s.name);
          });
        } else if (s.value.kind === "record_lit" || s.value.kind === "array_lit" || s.value.kind === "comprehension") {
          // An unannotated literal / comprehension gets its own anonymous type (`[T]`).
          diag.capture(() => {
            const inferred = inferLiteralType(s.value, litCtx());
            if (!inferred.ok) {
              const loc = inferred.loc ?? s.loc;
              diag.error(filePath, loc.line, loc.col, "E_VALIDATE", inferred.message);
            } else if (inferred.type.kind === "empty_array") {
              // An unannotated `[]` has no element type to infer.
              diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", `annotate it: const ${s.name}: [string] = []`);
            } else {
              scope.recordTypes.set(s.name, toTypeExpr(inferred.type));
            }
          });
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
            const recType = callRecordType(s.value.callee.value, scope);
            if (recType !== undefined) scope.recordTypes.set(s.name, recType);
          }
        } else if (s.value.kind === "coalesce") {
          // `const m = r.meta ?? { … }` binds a definite value of the source's type.
          const srcCtx = { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) };
          const info = resolveSourceInfo(s.value.coalesce.source, srcCtx);
          if (info.kind === "typed" && (info.type.kind === "record" || info.type.kind === "array")) {
            scope.recordTypes.set(s.name, info.type);
          } else if (info.kind === "typed" && isDefiniteNumber(info.type)) {
            // `const n = xs[0] ?? 0` / `const n = r.count ?? 0` is a number.
            scope.numberVars.add(s.name);
          }
        } else if (s.value.kind === "literal") {
          // `const r2 = r` / `const f = r.meta`: a whole-string interpolation of a
          // record path carries the record / array type. An optional source
          // (`const name = r.user.name`) binds `name` as optional (optional values).
          const path = wholeInterpolationPath(s.value.raw);
          const srcCtx = { recordTypes: flatRecordTypes(scope), optionalTypes: flatOptionalTypes(scope) };
          const info = path !== undefined ? resolveSourceInfo(path, srcCtx) : undefined;
          if (info?.kind === "typed" && info.optional) {
            scope.optionalTypes.set(s.name, info.type);
          } else {
            const recType = constRecordType(flatRecordTypes(scope), path);
            if (recType !== undefined) scope.recordTypes.set(s.name, recType);
            // `const n = r.count` / `const n = xs.length` binds a number index name.
            if (info?.kind === "typed" && !info.optional && isDefiniteNumber(info.type)) {
              scope.numberVars.add(s.name);
            }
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
        // this declaration point — snapshot them before registering the decl.
        const inheritedKnownVars = flatVars(scope);
        if (s.decl.kind === "def") {
          // Self-recursion: the def's own name is visible inside its body (but
          // NOT its later siblings, which are added to `scope.locals` only when
          // their own `local_decl` step is reached). A forward `run` to a
          // sibling declared later therefore stays an unknown-local error.
          const selfLocals = flatLocals(scope);
          selfLocals.set(name, localSymFromDecl(s.decl));
          validateDef(s.decl.def, mod, inheritedKnownVars, selfLocals);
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
            const recType = callRecordType(s.body.callee.value, scope);
            if (recType !== undefined) scope.recordTypes.set(s.captureName, recType);
          }
        }
        diag.capture(() => validateStep(s, stepCtx(scope, recoverBindings)));
        if (s.catch) {
          const catchSteps = "single" in s.catch ? [s.catch.single] : s.catch.block;
          descend(catchSteps, childScope(scope), new Set([s.catch.bindings.failure]), returnCheck);
        }
        if (s.recover) {
          const recoverSteps = "single" in s.recover ? [s.recover.single] : s.recover.block;
          descend(recoverSteps, childScope(scope), new Set([s.recover.bindings.failure]), returnCheck);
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
        if (el && (el.kind === "record" || el.kind === "array" || el.kind === "enum" || isBooleanType(el))) {
          // A `boolean` element binds its type too, so `if x == true` checks.
          body.recordTypes.set(s.iterVar, el);
        } else if (isDefiniteNumber(el)) {
          // `for n in r.counts` over a `[number]` — `n` is a valid index name.
          body.numberVars.add(s.iterVar);
        }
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
    if (type) {
      if (type.kind === "record" || type.kind === "array" || type.kind === "enum") sc.recordTypes.set(name, type);
      else if (isDefiniteNumber(type)) sc.numberVars.add(name);
    }
  };

  // Every typed parameter gets its declared static type inside the def. Expand each
  // annotation against this module; an unresolvable type ref is reported once at the
  // def line. A non-optional parameter seeds the scope's definite-type map so a bare
  // use carries its type: `def apply(r: Review)` makes `r.status` checkable, and
  // `def f(n: number)` makes `n` a number (so `const m: number = n` is assignable).
  // An optional parameter (`def greet(name: string?)`) is a `T?` source instead: its
  // definite type seeds `optionalTypes` (any kind), so a bare use in the body needs
  // `??` and the optional-value helpers treat it exactly like an optional capture.
  const optionalParams = new Set(def.paramOptional ?? []);
  const paramRecordTypes = new Map<string, TypeExpr>();
  const paramOptionalTypes = new Map<string, TypeExpr>();
  const paramNumberVars = new Set<string>();
  for (const [p, t] of Object.entries(def.paramTypes ?? {})) {
    const expanded = expandType(t, filePath, typeWorld);
    if (!expanded.ok) {
      diag.capture(() =>
        diag.error(filePath, def.loc.line, def.loc.col, "E_VALIDATE", expandErrorMessage(expanded.error, annotationName(t))),
      );
      continue;
    }
    if (optionalParams.has(p)) {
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
        `def "${def.name}" declares : ${returnTypeName} but can finish without returning one`,
      ),
    );
  }
}

/**
 * Check one typed-def `return` against the declared type `target`. A plain-string
 * return for a record type gets the "text becomes a record only through a prompt
 * or script" hint; a wrong-shape record names the first differing field (through
 * the shared assignability message).
 */
function checkTypedReturn(
  diag: import("../diagnostics").Diagnostics,
  filePath: string,
  defName: string,
  typeName: string,
  s: Extract<StepDef, { type: "return" }>,
  target: TypeExpr,
  litCtx: LiteralTypeCtx,
): void {
  const res = checkLiteralAgainst(s.value, target, litCtx);
  if (res.ok) return;
  const topInfer = inferExprType(s.value, litCtx);
  const isString =
    topInfer.ok &&
    ((topInfer.type.kind === "scalar" && topInfer.type.type === "string") || topInfer.type.kind === "string_lit");
  const message =
    isString && target.kind === "record"
      ? `def "${defName}" returns ${typeName}, got string; text becomes a record only through a prompt or script that declares returns ${typeName}`
      : `def "${defName}" returns ${typeName}: ${res.message}`;
  const loc = s.value.kind === "record_lit" || s.value.kind === "array_lit" ? s.value.loc : s.loc;
  diag.error(filePath, loc.line, loc.col, "E_VALIDATE", message);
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

/** Display name of an annotation type (`Review`, `lib.Review`, or its shape). */
function annotationName(t: TypeExpr): string {
  if (t.kind === "type_ref") return t.alias !== undefined ? `${t.alias}.${t.name}` : t.name;
  if (t.kind === "scalar") return t.type;
  if (t.kind === "array") return `[${annotationName(t.element)}]`;
  if (t.kind === "enum") return t.values.map((v) => `"${v}"`).join(" | ");
  return "the declared type";
}

/**
 * Check a `const name: T = value` against its declared type and return the
 * resolved type to bind under `name`, or `undefined` on an error (already
 * reported). A string value for a record type carries the "text becomes a record
 * only through a prompt or script" hint from the design doc.
 */
function checkAnnotatedConst(
  diag: import("../diagnostics").Diagnostics,
  filePath: string,
  s: Extract<Def["steps"][number], { type: "const" }>,
  litCtx: LiteralTypeCtx,
  typeWorld: import("../type-world").TypeWorld,
): TypeExpr | undefined {
  const annotation = s.annotation!;
  const expanded = expandType(annotation, filePath, typeWorld);
  if (!expanded.ok) {
    diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", expandErrorMessage(expanded.error, annotationName(annotation)));
    return undefined;
  }
  const expandedType = expanded.type;
  const res = checkLiteralAgainst(s.value, expandedType, litCtx);
  if (!res.ok) {
    const name = annotationName(annotation);
    // A plain-string value for a record type gets the "text becomes a record …" hint.
    const topInfer = inferExprType(s.value, litCtx);
    const isString =
      topInfer.ok && ((topInfer.type.kind === "scalar" && topInfer.type.type === "string") || topInfer.type.kind === "string_lit");
    const message = isString && expandedType.kind === "record"
      ? `"${s.name}" is ${name}, got string; text becomes a record only through a prompt or script that declares returns ${name}`
      : `"${s.name}" is not assignable to ${name}: ${res.message}`;
    diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", message);
  }
  return expandedType;
}

/** Best-effort location for an exec body — used to attribute capture-binding errors. */
function execBodyLoc(body: Expr): { line: number; col: number } | undefined {
  if (body.kind === "call") return body.callee.loc;
  if (body.kind === "prompt" || body.kind === "shell") return body.loc;
  if (body.kind === "match") return body.match.loc;
  return undefined;
}
