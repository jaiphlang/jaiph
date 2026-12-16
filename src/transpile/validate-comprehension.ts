// List-comprehension validation (`[ <element> for x in xs [ if … ] ]`). Split out
// of `validate-expr.ts` (analyzability line cap). The element validator is passed
// in as `validateValue` to avoid an import cycle with `validate-expr`.

import type { ComprehensionFilter, Expr } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { isFieldPath } from "../field-path";
import { isBooleanType, resolveForSource } from "./validate-field-path";
import {
  checkCondOperandRef,
  checkPlainSubjectNumeric,
  checkSubjectLeaf,
  optionalUseMessage,
  resolveSourceInfo,
  resolveSubjectLeaf,
  validateCoalesce,
  validateSubjectForwardConst,
} from "./validate-step-helpers";
import type { ValidatorCtx } from "./validate-step-ctx";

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
  const childCtx = comprehensionChildCtx(ctx, expr.iterVar, elementType);
  if (expr.filter) validateComprehensionFilter(expr.filter, expr.sourceLoc, childCtx);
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

/** A child context that binds the comprehension loop variable to its element type. */
function comprehensionChildCtx(ctx: ValidatorCtx, iterVar: string, el: TypeExpr | undefined): ValidatorCtx {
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
  return { ...ctx, knownVars, recordTypes, numberVars };
}

/** Validate a comprehension `if` filter: same checks as a block `if` condition, loop var in scope. */
function validateComprehensionFilter(
  filter: ComprehensionFilter,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  if (filter.operand.kind === "regex") {
    try {
      new RegExp(filter.operand.source);
    } catch {
      ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", `invalid regex in if condition: /${filter.operand.source}/`);
    }
  }
  checkCondOperandRef(filter.operand, filter.operator, loc, ctx);
  const probe = { kind: "if" as const, operator: filter.operator, operand: filter.operand };
  if (filter.coalesce) {
    const t = validateCoalesce(filter.coalesce, ctx);
    if (t) checkSubjectLeaf({ kind: "leaf", type: t, name: filter.subject }, loc, ctx, probe);
    return;
  }
  const info = resolveSourceInfo(filter.subject, ctx);
  if (info.kind === "typed" && info.optional) {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", optionalUseMessage(filter.subject));
    return;
  }
  const leaf = resolveSubjectLeaf(filter.subject, loc, ctx);
  if (leaf.kind === "leaf") checkSubjectLeaf(leaf, loc, ctx, probe);
  else if (leaf.kind === "plain") checkPlainSubjectNumeric(filter.subject, filter.operator, filter.operand, loc, ctx);
  validateSubjectForwardConst(filter.subject, loc, ctx);
}
