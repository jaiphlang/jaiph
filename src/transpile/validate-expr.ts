import type { Expr, MatchPatternDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import {
  BARE_SEND_REF_MSG,
  PROMPT_REF_EXPECT,
  validateRef,
} from "./validate-ref-resolution";
import { validatePromptReturnsSchema } from "./validate-prompt-schema";
import { validateReturnsRef } from "./validate-types";
import { validateManagedWorkflowShell } from "./validate-substitution";
import {
  stripDoubleQuotes,
  validateSimpleInterpolationIdentifiers,
} from "./validate-string";
import { validateMatchExpr } from "./validate-match";
import {
  validateComprehension,
  validateLiteralRefs,
  validateMatchArmTypes,
  validateStringComprehensions,
  validateTypedCallArgs,
} from "./validate-literal-refs";
export { validateCondition, validateStringComprehensions, validateTypedChannelSend } from "./validate-literal-refs";
import {
  calleeOptionalSlots,
  checkSubjectLeaf,
  extractConstScriptName,
  makeImportedKindLookup,
  makeSubEnv,
  optionalUseMessage,
  promptBareIdentifier,
  resolvePromptDef,
  resolveSourceInfo,
  resolveSubjectLeaf,
  validateArgVarRefs,
  validateArity,
  validateCoalesce,
  validateDotFieldRefs,
  validateDottedRef,
  validateInlineStringCaptures,
  validateNestedCallArgs,
  validateNoShellRedirection,
  validateSubjectForwardConst,
  wholeInterpolationPath,
} from "./validate-step-helpers";
import type { ExprLabel, ValidatorCtx } from "./validate-step-ctx";

// Expression-level validators: the `validateExpr` dispatcher and its per-kind
// bodies. Split out of `validate-step.ts` so the step dispatcher stays small.

/** The string-literal values of a match pattern (descending into alternation); regex / wildcard excluded. */
function stringLiteralPatterns(pattern: MatchPatternDef): string[] {
  if (pattern.kind === "string_literal") return [pattern.value];
  if (pattern.kind === "alternation") return pattern.patterns.flatMap(stringLiteralPatterns);
  return [];
}

/** True when a match pattern is (or has an alternand that is) `true` / `false`. */
function hasBooleanPattern(pattern: MatchPatternDef): boolean {
  if (pattern.kind === "alternation") return pattern.patterns.some(hasBooleanPattern);
  return pattern.kind === "boolean";
}

export function validateExpr(
  expr: Expr,
  stepLoc: { line: number; col: number },
  label: ExprLabel,
  ctx: ValidatorCtx,
): void {
  if (expr.kind === "literal") {
    validateLiteralExpr(expr, stepLoc, label, ctx);
    return;
  }
  if (expr.kind === "call") {
    validateCallable(expr, ctx);
    return;
  }
  if (expr.kind === "inline_script") {
    validateArgVarRefs(ctx.diag, ctx.ast.filePath, stepLoc, expr.args, ctx.knownVars, ctx.recoverBindings, ctx);
    validateNestedCallArgs(expr.args, stepLoc, ctx);
    return;
  }
  if (expr.kind === "match") {
    validateMatchExpr(ctx.diag, ctx.ast.filePath, expr.match, ctx.knownVars);
    // A `call` arm resolves its callee and checks arity through the same path as
    // any other call, so an unknown def/script in an arm is `E_VALIDATE` at
    // compile time instead of failing only at run time.
    for (const arm of expr.match.arms) {
      if (arm.body.kind === "call") {
        validateCallable({ kind: "call", callee: arm.body.callee, args: arm.body.args }, ctx);
      }
    }
    validateMatchArmTypes(expr.match, ctx);
    const matchProbe = {
      kind: "match" as const,
      literals: expr.match.arms.flatMap((arm) => stringLiteralPatterns(arm.pattern)),
      hasBoolean: expr.match.arms.some((arm) => hasBooleanPattern(arm.pattern)),
    };
    // `match subject ?? default { … }` (optional values): validate the coalesce and
    // check arm literals against the source's definite type `T`.
    if (expr.match.coalesce) {
      const t = validateCoalesce(expr.match.coalesce, ctx);
      if (t) checkSubjectLeaf({ kind: "leaf", type: t, name: expr.match.subject }, expr.match.loc, ctx, matchProbe);
      return;
    }
    const info = resolveSourceInfo(expr.match.subject, ctx);
    if (info.kind === "typed" && info.optional) {
      ctx.diag.error(ctx.ast.filePath, expr.match.loc.line, expr.match.loc.col, "E_VALIDATE", optionalUseMessage(expr.match.subject));
      return;
    }
    const leaf = resolveSubjectLeaf(expr.match.subject, expr.match.loc, ctx);
    if (leaf.kind === "leaf") {
      checkSubjectLeaf(leaf, expr.match.loc, ctx, matchProbe);
    } else if (leaf.kind === "plain" && matchProbe.hasBoolean) {
      // A bare non-record subject is a string (or a known `number` binding), never a boolean.
      const type: TypeExpr = { kind: "scalar", type: ctx.numberVars?.has(expr.match.subject) ? "number" : "string" };
      checkSubjectLeaf({ kind: "leaf", type, name: expr.match.subject }, expr.match.loc, ctx, matchProbe);
    }
    validateSubjectForwardConst(expr.match.subject, expr.match.loc, ctx);
    return;
  }
  if (expr.kind === "prompt") {
    validatePromptExpr(expr, stepLoc, label, ctx);
    return;
  }
  if (expr.kind === "record_lit" || expr.kind === "array_lit") {
    validateLiteralRefs(expr, stepLoc, ctx, (v, loc, c) => validateExpr(v, loc, "const", c));
    return;
  }
  if (expr.kind === "coalesce") {
    validateCoalesce(expr.coalesce, ctx);
    return;
  }
  if (expr.kind === "comprehension") {
    validateComprehension(expr, ctx, (v, loc, c) => validateExpr(v, loc, "const", c));
    return;
  }
  if (expr.kind === "fold") {
    // A fold is scoped and descended by `validate-def-scope.ts` (it owns the
    // single recursive `StepDef[]` walk, needed for the acc / x bindings and the
    // body's own `return`-against-`T` check). Nothing to do at the value level.
    return;
  }
  if (expr.kind === "bare_ref") {
    if (label !== "send") {
      ctx.diag.error(
        ctx.ast.filePath,
        expr.ref.loc.line,
        expr.ref.loc.col,
        "E_VALIDATE",
        "bare reference is only valid as a send payload",
      );
    }
    validateRef(expr.ref, ctx.ast, ctx.refCtx, {
      mode: "bare_send_rhs",
      bareSend: BARE_SEND_REF_MSG,
      lookupImportedKind: makeImportedKindLookup(ctx),
    });
    return;
  }
  if (expr.kind === "shell") {
    if (label !== "send") {
      ctx.diag.error(
        ctx.ast.filePath,
        expr.loc.line,
        expr.loc.col,
        "E_VALIDATE",
        "raw shell fragment is only valid as a send payload",
      );
    }
    validateManagedWorkflowShell(expr.command, makeSubEnv(ctx, expr.loc));
    return;
  }
}

function validateLiteralExpr(
  expr: Extract<Expr, { kind: "literal" }>,
  stepLoc: { line: number; col: number },
  label: ExprLabel,
  ctx: ValidatorCtx,
): void {
  validateStringComprehensions(stripDoubleQuotes(expr.raw), stepLoc, ctx, (v, loc, c) => validateExpr(v, loc, "const", c));
  if (label === "send") {
    const inner = expr.raw.startsWith('"') && expr.raw.endsWith('"') ? expr.raw.slice(1, -1) : expr.raw;
    validateInlineStringCaptures(inner, stepLoc, ctx);
    validateDotFieldRefs(inner, stepLoc, ctx);
    validateSimpleInterpolationIdentifiers(
      inner,
      ctx.ast.filePath,
      stepLoc.line,
      stepLoc.col,
      "send",
      ctx.knownVars,
      ctx.scope.kind,
      ctx.recordTypes,
      ctx.recoverBindings,
      ctx.localScripts,
    );
    return;
  }
  if (label === "return") {
    if (expr.raw.startsWith('"')) {
      const retInner = stripDoubleQuotes(expr.raw);
      validateInlineStringCaptures(retInner, stepLoc, ctx);
      if (ctx.scope.withPromptSchemas) {
        // A whole-value return path (`return r.user.name`) is a return slot: an
        // optional value is allowed here and the `: T?` rule is enforced in
        // `validate-def-scope`. Interpolated-string refs stay a `use` (need `??`).
        const retPath = wholeInterpolationPath(expr.raw);
        if (retPath !== undefined && (retPath.includes(".") || retPath.includes("["))) {
          validateDottedRef(retPath, stepLoc, ctx, "slot");
        } else {
          validateDotFieldRefs(retInner, stepLoc, ctx);
        }
      }
      validateSimpleInterpolationIdentifiers(
        retInner,
        ctx.ast.filePath,
        stepLoc.line,
        stepLoc.col,
        "return",
        ctx.knownVars,
        ctx.scope.kind,
        ctx.scope.withPromptSchemas ? ctx.recordTypes : undefined,
        ctx.recoverBindings,
        ctx.localScripts,
      );
    }
    return;
  }
  // const / exec — same string-content handling
  const scriptName = extractConstScriptName(expr.raw);
  if (scriptName && ctx.localScripts.has(scriptName)) {
    ctx.diag.error(
      ctx.ast.filePath,
      stepLoc.line,
      stepLoc.col,
      "E_VALIDATE",
      `scripts are not values; "${scriptName}" is a script definition`,
    );
  }
  const inner = stripDoubleQuotes(expr.raw);
  validateInlineStringCaptures(inner, stepLoc, ctx);
  if (ctx.scope.withPromptSchemas) {
    // `const f = r.meta` / `const v = xs[0]` desugars to a whole-string
    // interpolation of a path: validate it in a `slot` context, where binding an
    // optional record / array / index leaf is allowed (reading it as text inside a
    // larger string stays a `use` and needs `??`).
    const bindPath = label === "const" ? wholeInterpolationPath(expr.raw) : undefined;
    if (bindPath !== undefined && (bindPath.includes(".") || bindPath.includes("["))) {
      validateDottedRef(bindPath, stepLoc, ctx, "slot");
    } else {
      validateDotFieldRefs(inner, stepLoc, ctx);
    }
  }
  validateSimpleInterpolationIdentifiers(
    inner,
    ctx.ast.filePath,
    stepLoc.line,
    stepLoc.col,
    "const",
    ctx.knownVars,
    ctx.scope.kind,
    ctx.scope.withPromptSchemas ? ctx.recordTypes : undefined,
    ctx.recoverBindings,
    ctx.localScripts,
  );
}

function validatePromptExpr(
  expr: Extract<Expr, { kind: "prompt" }>,
  stepLoc: { line: number; col: number },
  label: ExprLabel,
  ctx: ValidatorCtx,
): void {
  if (label !== "const" && label !== "exec") {
    ctx.diag.error(
      ctx.ast.filePath,
      stepLoc.line,
      stepLoc.col,
      "E_VALIDATE",
      `prompt is not a valid ${label} value`,
    );
  }
  // Named-prompt invocation: `prompt foo(args)`. Body / returns / use live on
  // the module-level PromptDef; validate it as a call site.
  if (expr.name !== undefined) {
    validateNamedPromptCall(expr, ctx);
    return;
  }
  const promptIdent = promptBareIdentifier(expr.raw);
  if (promptIdent && ctx.localScripts.has(promptIdent)) {
    ctx.diag.error(
      ctx.ast.filePath,
      stepLoc.line,
      stepLoc.col,
      "E_VALIDATE",
      `scripts are not promptable; "${promptIdent}" is a script — use a string const instead`,
    );
  }
  if (expr.returns !== undefined) {
    validatePromptReturnsSchema(expr.returns, ctx.ast.filePath, stepLoc.line, stepLoc.col);
  }
  if (expr.returnsRef !== undefined) {
    validateReturnsRef(ctx.diag, ctx.ast.filePath, expr.returnsRef, stepLoc, ctx.typeWorld);
  }
  const pcInner = stripDoubleQuotes(expr.raw);
  validateStringComprehensions(pcInner, stepLoc, ctx, (v, loc, c) => validateExpr(v, loc, "const", c));
  validateInlineStringCaptures(pcInner, stepLoc, ctx);
  validateDotFieldRefs(pcInner, stepLoc, ctx);
  validateSimpleInterpolationIdentifiers(
    pcInner,
    ctx.ast.filePath,
    stepLoc.line,
    stepLoc.col,
    "prompt",
    ctx.knownVars,
    ctx.scope.kind,
    ctx.recordTypes,
    ctx.recoverBindings,
    ctx.localScripts,
  );
}

function validateNamedPromptCall(
  expr: Extract<Expr, { kind: "prompt" }>,
  ctx: ValidatorCtx,
): void {
  const ref = expr.name!;
  const loc = expr.loc;
  validateNoShellRedirection(ctx.diag, ctx.ast.filePath, loc, "prompt", expr.args);
  validateRef({ value: ref, loc }, ctx.ast, ctx.refCtx, { mode: "expect", expect: PROMPT_REF_EXPECT });
  const def = resolvePromptDef(ref, ctx.ast, ctx.refCtx);
  // A defaulted prompt parameter (`prompt greet(name: string = "x")`, parameter
  // defaults) is an optional call slot: a trailing argument may be omitted, and a
  // `T?` argument into its slot is accepted (rule 4).
  const optionalSlots = new Set<number>();
  if (def) {
    const defaulted = new Set(Object.keys(def.paramDefaults ?? {}));
    def.params.forEach((p, i) => {
      if (defaulted.has(p)) optionalSlots.add(i);
    });
    const required = def.params.filter((p) => !defaulted.has(p)).length;
    const argCount = expr.args?.length ?? 0;
    if (argCount < required || argCount > def.params.length) {
      const expected = required === def.params.length ? `${def.params.length}` : `${required} to ${def.params.length}`;
      ctx.diag.error(
        ctx.ast.filePath,
        loc.line,
        loc.col,
        "E_VALIDATE",
        `prompt "${ref}" expects ${expected} argument(s) (${def.params.join(", ") || "none"}), but got ${argCount}`,
      );
    }
  }
  validateArgVarRefs(ctx.diag, ctx.ast.filePath, loc, expr.args, ctx.knownVars, ctx.recoverBindings, ctx, optionalSlots);
}

/**
 * A named prompt whose definition carries a `returns` schema must be captured
 * (same rule as an inline `prompt … returns`). Resolves the schema from the
 * PromptDef; the exec-step visitor calls this once it knows `captureName`.
 */
export function validateNamedPromptReturnsCapture(
  expr: Extract<Expr, { kind: "prompt" }>,
  captureName: string | undefined,
  ctx: ValidatorCtx,
): void {
  if (expr.name === undefined || captureName) return;
  const def = resolvePromptDef(expr.name, ctx.ast, ctx.refCtx);
  if (def?.returns === undefined && def?.returnsRef === undefined) return;
  ctx.diag.error(
    ctx.ast.filePath,
    expr.loc.line,
    expr.loc.col,
    "E_PARSE",
    `prompt "${expr.name}" has a "returns" schema and must capture to a variable (e.g. const result = prompt ${expr.name}(...))`,
  );
}

/**
 * The five checks every call site repeats: shell-redirection, nested-unmanaged
 * call inside literals, ref resolution, arity, and var-arg resolution.
 */
function validateCallable(expr: Expr, ctx: ValidatorCtx): void {
  if (expr.kind === "call") {
    const loc = expr.callee.loc;
    validateNoShellRedirection(ctx.diag, ctx.ast.filePath, loc, "call", expr.args);
    if (
      !expr.callee.value.includes(".") &&
      ctx.knownVars.has(expr.callee.value) &&
      !ctx.localScripts.has(expr.callee.value) &&
      !ctx.localDefs.has(expr.callee.value)
    ) {
      ctx.diag.error(
        ctx.ast.filePath,
        loc.line,
        loc.col,
        "E_VALIDATE",
        `strings are not executable; "${expr.callee.value}" is a string — use a script instead`,
      );
    }
    validateRef(expr.callee, ctx.ast, ctx.refCtx, {
      mode: "expect",
      expect: ctx.scope.runRefExpect,
    });
    validateArity(ctx.diag, ctx.ast.filePath, loc, expr.callee.value, expr.args, ctx.ast, ctx.refCtx);
    const optionalSlots = calleeOptionalSlots(expr.callee.value, ctx.ast, ctx.refCtx);
    validateArgVarRefs(ctx.diag, ctx.ast.filePath, loc, expr.args, ctx.knownVars, ctx.recoverBindings, ctx, optionalSlots);
    validateNestedCallArgs(expr.args, loc, ctx);
    // A comprehension argument validates like any value (its element refs, source,
    // and filter); `validateArgVarRefs` skips it (it is not a data-only literal).
    for (const a of expr.args ?? []) {
      if (a.kind === "record_lit" && a.value.kind === "comprehension") {
        validateExpr(a.value, loc, "const", ctx);
      }
    }
    // Typed parameters: each argument bound to a `name: T` parameter must be
    // assignable to `T` (direct / alias / async / match-arm calls all land here).
    validateTypedCallArgs(expr.callee.value, expr.args, loc, ctx);
  }
}

