// List-comprehension validation (`[ <element> for x in xs [ if … ] ]`). Split out
// of `validate-expr.ts` (analyzability line cap). The element validator is passed
// in as `validateValue` to avoid an import cycle with `validate-expr`.

import type { Expr } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { isFieldPath } from "../field-path";
import { isBooleanType, resolveForSource } from "./validate-field-path";
import { optionalUseMessage, resolveSourceInfo, validateCoalesce } from "./validate-step-helpers";
import { validateCondition } from "./validate-condition";
export { validateCondition };
import { nameCollisionMessage, type ValidatorCtx } from "./validate-step-ctx";

/**
 * Validate a list comprehension: the source must be an array (reusing the `for`
 * source rule), the element / filter are checked with the loop variable bound to
 * the element type, and a bare `T?` element (an optional field / index) is
 * rejected unless coalesced. `validateValue` validates the element expression (the
 * `validate-expr` dispatcher, injected to break the import cycle).
 */
export function validateComprehension(
  expr: Extract<Expr, { kind: "comprehension" }>,
  ctx: ValidatorCtx,
  validateValue: (v: Expr, loc: { line: number; col: number }, ctx: ValidatorCtx) => void,
): void {
  const elementType = resolveComprehensionSource(expr, ctx);
  // No shadowing: the loop variable may not reuse a name visible here.
  const prev = ctx.bindingOf?.(expr.iterVar);
  if (prev) ctx.diag.error(ctx.ast.filePath, expr.loc.line, expr.loc.col, "E_VALIDATE", nameCollisionMessage(expr.iterVar, prev, ctx.ast.filePath));
  const childCtx = comprehensionChildCtx(ctx, expr, elementType);
  // The filter is the `if` grammar with the loop variable in scope (calls included).
  if (expr.filter) validateCondition(expr.filter, expr.sourceLoc, childCtx, validateValue);
  validateValue(expr.element, expr.loc, childCtx);
  // An array cannot hold an absent value: a bare `T?` field / index element needs `??`.
  const el = expr.element;
  if (el.kind === "literal" && isFieldPath(el.raw)) {
    const info = resolveSourceInfo(el.raw, childCtx);
    if (info.kind === "error") {
      ctx.diag.error(ctx.ast.filePath, expr.loc.line, expr.loc.col, "E_VALIDATE", info.message);
    } else if (info.kind === "typed" && info.optional) {
      ctx.diag.error(ctx.ast.filePath, expr.loc.line, expr.loc.col, "E_VALIDATE", optionalUseMessage(el.raw));
    }
  }
}

/** Resolve a comprehension's source to its element type, reporting a non-array source. */
function resolveComprehensionSource(
  expr: Extract<Expr, { kind: "comprehension" }>,
  ctx: ValidatorCtx,
): TypeExpr | undefined {
  if (expr.coalesce) {
    validateCoalesce(expr.coalesce, ctx);
    const info = resolveSourceInfo(expr.coalesce.source, ctx);
    return info.kind === "typed" && info.type.kind === "array" ? info.type.element : undefined;
  }
  const src = resolveForSource(expr.sourceVar, ctx, ctx.knownVars);
  if (src.kind === "error") {
    ctx.diag.error(ctx.ast.filePath, expr.sourceLoc.line, expr.sourceLoc.col, "E_VALIDATE", src.message);
    return undefined;
  }
  return src.element;
}

/** A child context that binds the comprehension loop variable to its element type (and binding site). */
function comprehensionChildCtx(ctx: ValidatorCtx, expr: Extract<Expr, { kind: "comprehension" }>, el: TypeExpr | undefined): ValidatorCtx {
  const iterVar = expr.iterVar;
  const site = { kind: "comprehension variable", line: expr.loc.line };
  const bindingOf = (name: string) => (name === iterVar ? site : ctx.bindingOf?.(name));
  const knownVars = new Set(ctx.knownVars);
  knownVars.add(iterVar);
  const recordTypes = new Map(ctx.recordTypes);
  const numberVars = new Set(ctx.numberVars ?? []);
  // A `boolean` / `number` element binds its type too, so a filter can test
  // `x == true` and `{ n: x }` keeps the number (the runtime binds it typed); a
  // `number` element is also a valid index name.
  if (el && (el.kind === "record" || el.kind === "array" || el.kind === "enum" || isBooleanType(el) || (el.kind === "scalar" && el.type === "number"))) {
    recordTypes.set(iterVar, el);
  }
  if (el && el.kind === "scalar" && el.type === "number") numberVars.add(iterVar);
  return { ...ctx, knownVars, recordTypes, numberVars, bindingOf };
}
