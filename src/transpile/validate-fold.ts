// Validation helpers for a postfix `fold` (`SOURCE fold (acc: T = init, x) { … }`).
// The body is scoped and descended by `validate-def-scope.ts` (it owns the single
// recursive `StepDef[]` walk); this module holds the pieces that do not need that
// walk: resolving the source element type, expanding the accumulator type `T`
// (rejecting `T?`), checking the starting value is assignable to `T`, rejecting
// `async` anywhere in the body, and checking one `return` against `T`.

import type { CoalesceDefault, Expr, StepDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import type { Diagnostics } from "../diagnostics";
import { errorAt, expandType, expandErrorMessage } from "../type-world";
import { resolveForSource } from "./validate-field-path";
import { validateCoalesce } from "./validate-step-helpers";
import { checkLiteralAgainst, inferExprType, type LiteralTypeCtx } from "./validate-literal";
import type { ValidatorCtx } from "./validate-step-ctx";

type Fold = Extract<Expr, { kind: "fold" }>;

/** Display name of a (possibly expanded) type, for assignability messages. */
export function foldTypeName(t: TypeExpr): string {
  if (t.kind === "type_ref") return t.alias !== undefined ? `${t.alias}.${t.name}` : t.name;
  if (t.kind === "scalar") return t.type;
  if (t.kind === "array") return `[${foldTypeName(t.element)}]`;
  if (t.kind === "enum") return t.values.map((v) => `"${v}"`).join(" | ");
  return "the accumulator type";
}

/** The `LiteralTypeCtx` for a `ValidatorCtx` (shared by the init / return checks). */
function litCtxOf(ctx: ValidatorCtx): LiteralTypeCtx {
  return {
    recordTypes: ctx.recordTypes,
    optionalTypes: ctx.optionalTypes,
    resolveCallType: ctx.resolveCallType ?? (() => undefined),
    resolvePromptType: ctx.resolvePromptType ?? (() => undefined),
  };
}

/**
 * Resolve the fold's source to its element type, reporting a non-array source (or
 * an optional source without `?? []`). Mirrors the comprehension / `for` source
 * rule exactly.
 */
export function foldElementType(fold: Fold, ctx: ValidatorCtx): TypeExpr | undefined {
  if (fold.coalesce) {
    const t = validateCoalesce(fold.coalesce, ctx);
    return t !== undefined && t.kind === "array" ? t.element : undefined;
  }
  const src = resolveForSource(fold.sourceVar, ctx, ctx.knownVars);
  if (src.kind === "error") {
    ctx.diag.error(ctx.ast.filePath, fold.sourceLoc.line, fold.sourceLoc.col, "E_VALIDATE", src.message);
    return undefined;
  }
  return src.element;
}

/**
 * Expand the accumulator type `T`, reporting an unresolvable type ref and the
 * `T?` optional case (the accumulator must be definite). Returns the expanded type
 * (or `undefined` on an error, so a downstream check is not a second error).
 */
export function expandFoldAccType(fold: Fold, ctx: ValidatorCtx): TypeExpr | undefined {
  if (fold.accType.kind === "optional") {
    ctx.diag.error(
      ctx.ast.filePath,
      fold.loc.line,
      fold.loc.col,
      "E_VALIDATE",
      "fold accumulator type cannot be optional; use a definite type with a definite starting value",
    );
    return undefined;
  }
  const expanded = expandType(fold.accType, ctx.ast.filePath, ctx.typeWorld);
  if (!expanded.ok) {
    const at = errorAt(expanded.error).at ?? fold.loc;
    ctx.diag.error(ctx.ast.filePath, at.line, at.col, "E_VALIDATE", expandErrorMessage(expanded.error, foldTypeName(fold.accType)));
    return undefined;
  }
  return expanded.type;
}

/**
 * Turn a `CoalesceDefault` (a `??` default, a fold starting value, or a parameter
 * default) into the `Expr` the shared assignability check reads. Shared with the
 * parameter-default check (`validate-param-default.ts`).
 */
export function coalesceDefaultToExpr(init: CoalesceDefault): Expr {
  if (init.kind === "data_lit") return init.value;
  if (init.kind === "name") return { kind: "literal", raw: init.name };
  return { kind: "literal", raw: init.raw };
}

/** Check the starting value `INIT` is assignable to the accumulator type `T` (rule 1). */
export function checkFoldInit(fold: Fold, accType: TypeExpr, ctx: ValidatorCtx): void {
  const file = ctx.ast.filePath;
  const { line, col } = fold.loc;
  if (fold.init.kind === "name") {
    const name = fold.init.name;
    const known = ctx.knownVars.has(name) || ctx.recordTypes.has(name) || ctx.optionalTypes?.has(name);
    if (!known) {
      ctx.diag.error(file, line, col, "E_VALIDATE", `fold starting value: unknown name "${name}"`);
      return;
    }
  }
  const res = checkLiteralAgainst(coalesceDefaultToExpr(fold.init), accType, litCtxOf(ctx));
  if (!res.ok) {
    ctx.diag.error(file, line, col, "E_VALIDATE", `fold starting value is not assignable to ${foldTypeName(accType)}: ${res.message}`);
  }
}

/** Does this Expr carry an `async` producer at its own level (not inside a nested fold)? */
function exprHasAsync(e: Expr): { loc: { line: number; col: number } } | null {
  if ((e.kind === "call") && e.async) return { loc: e.callee.loc };
  if (e.kind === "prompt" && e.async) return { loc: e.loc };
  if (e.kind === "record_lit") {
    for (const f of e.fields) { const r = exprHasAsync(f.value); if (r) return r; }
  }
  if (e.kind === "array_lit") {
    for (const el of e.elements) { const r = exprHasAsync(el); if (r) return r; }
  }
  if (e.kind === "comprehension") return exprHasAsync(e.element);
  // A nested fold owns its own async rejection; do not descend into it here.
  return null;
}

/**
 * Report the first `async` anywhere in the fold body (`E_VALIDATE`): a fold runs
 * strictly sequentially. Descends into `if` / `for` / `catch` / `recover` bodies
 * but not into a nested fold's body (that fold rejects its own `async`).
 */
export function rejectAsyncInFold(fold: Fold, ctx: ValidatorCtx): void {
  const report = (loc: { line: number; col: number }): void => {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", "async is not supported in a fold body; a fold runs strictly sequentially");
  };
  const walk = (steps: StepDef[]): void => {
    for (const s of steps) {
      if (s.type === "exec") {
        const r = exprHasAsync(s.body);
        if (r) { report(r.loc); return; }
        if (s.catch) walk("single" in s.catch ? [s.catch.single] : s.catch.block);
        if (s.recover) walk("single" in s.recover ? [s.recover.single] : s.recover.block);
      } else if (s.type === "const") {
        const r = exprHasAsync(s.value);
        if (r) { report(r.loc); return; }
      } else if (s.type === "return" || s.type === "send") {
        const r = exprHasAsync(s.value);
        if (r) { report(r.loc); return; }
      } else if (s.type === "if") {
        walk(s.body);
        if (s.elseBody) walk(s.elseBody);
      } else if (s.type === "for_each") {
        walk(s.body);
      }
    }
  };
  walk(fold.body);
}

/**
 * Check one fold-body `return` against the accumulator type `T`. A plain-string
 * return for a record type gets the "text becomes a record …" hint; any other
 * mismatch names the first differing field (through the shared assignability
 * message).
 */
export function checkFoldReturn(
  diag: Diagnostics,
  filePath: string,
  s: Extract<StepDef, { type: "return" }>,
  accType: TypeExpr,
  litCtx: LiteralTypeCtx,
): void {
  const res = checkLiteralAgainst(s.value, accType, litCtx);
  if (res.ok) return;
  const typeName = foldTypeName(accType);
  const topInfer = inferExprType(s.value, litCtx);
  const isString =
    topInfer.ok &&
    ((topInfer.type.kind === "scalar" && topInfer.type.type === "string") || topInfer.type.kind === "string_lit");
  const message =
    isString && accType.kind === "record"
      ? `fold return is ${typeName}, got string; text becomes a record only through a prompt or script that declares returns ${typeName}`
      : `fold return is not assignable to ${typeName}: ${res.message}`;
  const loc = s.value.kind === "record_lit" || s.value.kind === "array_lit" ? s.value.loc : s.loc;
  diag.error(filePath, loc.line, loc.col, "E_VALIDATE", message);
}
