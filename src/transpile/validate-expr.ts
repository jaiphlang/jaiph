import type { Arg, Expr, MatchPatternDef } from "../types";
import { findJaiphInterpolation, jaiphInterpolationInScriptMessage, parseNestedCallArg } from "../parser";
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
  validateJaiphStringContent,
  validatePromptString,
  validateReturnString,
  validateSimpleInterpolationIdentifiers,
} from "./validate-string";
import { validateMatchExpr } from "./validate-match";
import {
  checkSubjectLeaf,
  extractConstScriptName,
  makeImportedKindLookup,
  makeSubEnv,
  promptBareIdentifier,
  resolvePromptDef,
  resolveSubjectLeaf,
  validateArgVarRefs,
  validateArity,
  validateDotFieldRefs,
  validateDottedRef,
  validateInlineStringCaptures,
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
    const leaf = resolveSubjectLeaf(expr.match.subject, expr.match.loc, ctx);
    if (leaf.kind === "leaf") {
      checkSubjectLeaf(leaf, expr.match.loc, ctx, {
        kind: "match",
        literals: expr.match.arms.flatMap((arm) => stringLiteralPatterns(arm.pattern)),
      });
    }
    validateSubjectForwardConst(expr.match.subject, expr.match.loc, ctx);
    return;
  }
  if (expr.kind === "prompt") {
    validatePromptExpr(expr, stepLoc, label, ctx);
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
  if (label === "send") {
    const inner = expr.raw.startsWith('"') && expr.raw.endsWith('"') ? expr.raw.slice(1, -1) : expr.raw;
    validateJaiphStringContent(inner, ctx.ast.filePath, stepLoc.line, stepLoc.col, "send");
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
    validateReturnString(expr.raw, ctx.ast.filePath, stepLoc.line, stepLoc.col);
    if (expr.raw.startsWith('"')) {
      const retInner = stripDoubleQuotes(expr.raw);
      validateInlineStringCaptures(retInner, stepLoc, ctx);
      if (ctx.scope.withPromptSchemas) {
        validateDotFieldRefs(retInner, stepLoc, ctx);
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
    // `const f = r.meta` desugars to a whole-string interpolation of a dotted
    // path: validate it in a value context, where binding an optional record /
    // array field is rejected (reading one as text in a string stays legal).
    const bindPath = label === "const" ? wholeInterpolationPath(expr.raw) : undefined;
    if (bindPath !== undefined && bindPath.includes(".")) {
      validateDottedRef(bindPath, stepLoc, ctx, "value");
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
  validatePromptString(expr.raw, ctx.ast.filePath, stepLoc.line, stepLoc.col);
  if (expr.returns !== undefined) {
    validatePromptReturnsSchema(expr.returns, ctx.ast.filePath, stepLoc.line, stepLoc.col);
  }
  if (expr.returnsRef !== undefined) {
    validateReturnsRef(ctx.diag, ctx.ast.filePath, expr.returnsRef, stepLoc, ctx.typeWorld);
  }
  const pcInner = stripDoubleQuotes(expr.raw);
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
  if (def) {
    const argCount = expr.args?.length ?? 0;
    if (argCount !== def.params.length) {
      ctx.diag.error(
        ctx.ast.filePath,
        loc.line,
        loc.col,
        "E_VALIDATE",
        `prompt "${ref}" expects ${def.params.length} argument(s) (${def.params.join(", ") || "none"}), but got ${argCount}`,
      );
    }
  }
  validateArgVarRefs(ctx.diag, ctx.ast.filePath, loc, expr.args, ctx.knownVars, ctx.recoverBindings, ctx);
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
    validateArgVarRefs(ctx.diag, ctx.ast.filePath, loc, expr.args, ctx.knownVars, ctx.recoverBindings, ctx);
    validateNestedCallArgs(expr.args, loc, ctx);
  }
}

/**
 * Managed calls written as call arguments (`foo(bar(x))`, `foo('echo $1'(x))`)
 * are stored as literal argument text. Recognize them with the parser's shared
 * recognizer and apply the same checks as a top-level call: the callee resolves,
 * the arity matches, bare-identifier arguments are known, and a one-line
 * inline-script body has no Jaiph interpolation or doubled shebang.
 */
function validateNestedCallArgs(
  args: Arg[] | undefined,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  const fp = ctx.ast.filePath;
  for (const arg of args ?? []) {
    if (arg.kind !== "literal") continue;
    const nested = parseNestedCallArg(arg.raw);
    if (!nested) continue;
    if (nested.kind === "call") {
      validateRef({ value: nested.ref, loc }, ctx.ast, ctx.refCtx, {
        mode: "expect",
        expect: ctx.scope.runRefExpect,
      });
      validateArity(ctx.diag, fp, loc, nested.ref, nested.args, ctx.ast, ctx.refCtx);
    } else {
      const name = findJaiphInterpolation(nested.body);
      if (name !== null) ctx.diag.error(fp, loc.line, loc.col, "E_PARSE", jaiphInterpolationInScriptMessage(name));
      if (nested.lang && nested.body.trimStart().startsWith("#!")) {
        ctx.diag.error(
          fp,
          loc.line,
          loc.col,
          "E_PARSE",
          `interpreter tag "${nested.lang}" already sets the shebang — remove the manual "#!" line`,
        );
      }
    }
    validateArgVarRefs(ctx.diag, fp, loc, nested.args, ctx.knownVars, ctx.recoverBindings, ctx);
    validateNestedCallArgs(nested.args, loc, ctx);
  }
}

