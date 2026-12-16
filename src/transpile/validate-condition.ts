// Validation of an `if` / `else if` / comprehension-filter condition: every
// comparison is type-checked (subject type vs operator / operand, enum literals,
// optional subjects needing `??`), and a call subject / operand is validated like
// a call statement and typed by its callee's static return type. Shared by the
// `if` step (validate-step.ts) and the comprehension filter
// (validate-comprehension.ts). `validateValue` validates a call expression (the
// `validate-expr` dispatcher, injected to avoid an import cycle with it).

import type { CondCall, CondCompare, Condition, Expr } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { expandType } from "../type-world";
import { checkCoalesceDefault } from "./validate-coalesce";
import {
  checkCondOperandRef,
  checkPlainSubjectNumeric,
  checkSubjectLeaf,
  isNumberType,
  leafLabel,
  optionalOperandMessage,
  optionalUseMessage,
  resolveSourceInfo,
  resolveSubjectLeaf,
} from "./validate-field-path";
import { resolveDefReturnSpec, validateCoalesce, validateSubjectForwardConst } from "./validate-step-helpers";
import type { ValidatorCtx } from "./validate-step-ctx";

type Loc = { line: number; col: number };
type ValidateValue = (v: Expr, loc: Loc, ctx: ValidatorCtx) => void;

/** Validate every comparison of `cond`, reporting at `loc` (the `if` / filter position). */
export function validateCondition(cond: Condition, loc: Loc, ctx: ValidatorCtx, validateValue: ValidateValue): void {
  if (!("kind" in cond)) {
    validateCompare(cond, loc, ctx, validateValue);
    return;
  }
  if (cond.kind === "and" || cond.kind === "or") {
    validateCondition(cond.left, loc, ctx, validateValue);
    validateCondition(cond.right, loc, ctx, validateValue);
    return;
  }
  validateCondition(cond.cond, loc, ctx, validateValue);
}

/**
 * The static return of a called def / script: a typed def's declared type (and
 * whether it is `T?`), or a typed script's record / list type. `undefined` for an
 * untyped (string) or unresolvable callee. A nested def resolves from lexical
 * scope first, like every other call.
 */
function callReturn(ref: string, ctx: ValidatorCtx): { type: TypeExpr; optional: boolean } | undefined {
  const local = ctx.refCtx.localDefsByName?.get(ref);
  const spec = local
    ? { returnType: local.returnType, returnTypeOptional: local.returnTypeOptional, modulePath: ctx.ast.filePath }
    : ctx.localScripts.has(ref)
      ? undefined
      : resolveDefReturnSpec(ref, ctx.ast, ctx.refCtx);
  if (spec?.returnType !== undefined) {
    const ex = expandType(spec.returnType, spec.modulePath, ctx.typeWorld);
    return ex.ok ? { type: ex.type, optional: spec.returnTypeOptional === true } : undefined;
  }
  const scriptType = ctx.resolveCallType?.(ref);
  return scriptType ? { type: scriptType, optional: false } : undefined;
}

function callExpr(call: CondCall): Expr {
  return { kind: "call", callee: call.callee, ...(call.args ? { args: call.args } : {}) };
}

function validateCompare(c: CondCompare, loc: Loc, ctx: ValidatorCtx, validateValue: ValidateValue): void {
  const err = (message: string): void => ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);
  const { operator, operand } = c;
  if (operand.kind === "regex") {
    try {
      new RegExp(operand.source);
    } catch {
      err(`invalid regex in if condition: /${operand.source}/`);
    }
  }
  if (operand.kind === "number_call") {
    // A call on the right of an ordering operator must return a definite `number`.
    validateValue(callExpr(operand.call), operand.call.callee.loc, ctx);
    const ret = callReturn(operand.call.callee.value, ctx);
    if (ret?.optional) err(optionalOperandMessage(operand.call.text, operator));
    else if (!ret || !isNumberType(ret.type)) {
      err(`"${operand.call.text}" is a ${ret ? leafLabel(ret.type) : "string"}; ${operator} compares numbers`);
    }
  } else {
    checkCondOperandRef(operand, operator, loc, ctx);
  }
  const probe = { kind: "if" as const, operator, operand };
  if (c.call) {
    validateValue(callExpr(c.call), c.call.callee.loc, ctx);
    const type = callSubjectType(c, c.call, loc, ctx);
    if (type) checkSubjectLeaf({ kind: "leaf", type, name: c.subject }, loc, ctx, probe);
    return;
  }
  // `subject ?? default <op> operand` (optional values): validate the coalesce and
  // check the comparison against the source's definite type `T`.
  if (c.coalesce) {
    const t = validateCoalesce(c.coalesce, ctx);
    if (t) checkSubjectLeaf({ kind: "leaf", type: t, name: c.subject }, loc, ctx, probe);
    return;
  }
  const info = resolveSourceInfo(c.subject, ctx);
  if (info.kind === "typed" && info.optional) {
    err(optionalUseMessage(c.subject));
    return;
  }
  const leaf = resolveSubjectLeaf(c.subject, loc, ctx);
  if (leaf.kind === "leaf") checkSubjectLeaf(leaf, loc, ctx, probe);
  // A bare non-record subject is a string unless it is a known `number` binding.
  else if (leaf.kind === "plain") checkPlainSubjectNumeric(c.subject, operator, operand, loc, ctx);
  validateSubjectForwardConst(c.subject, loc, ctx);
}

/**
 * The type a call subject is compared as: its callee's return type (an untyped
 * call is a string). A `T?` return needs `?? <default>` (whose default must be
 * assignable to `T`); a definite one must not have one. `undefined` once an error
 * is reported.
 */
function callSubjectType(c: CondCompare, call: CondCall, loc: Loc, ctx: ValidatorCtx): TypeExpr | undefined {
  const ret = callReturn(call.callee.value, ctx);
  const type: TypeExpr = ret?.type ?? { kind: "scalar", type: "string" };
  if (c.coalesce) {
    if (!ret?.optional) {
      const { line, col } = c.coalesce.opLoc;
      ctx.diag.error(ctx.ast.filePath, line, col, "E_VALIDATE", `"${call.text}" is never missing; remove ?? and its default`);
      return undefined;
    }
    checkCoalesceDefault(c.coalesce, type, ctx);
    return type;
  }
  if (ret?.optional) {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", optionalUseMessage(call.text));
    return undefined;
  }
  return type;
}
