/**
 * Visitor table for the validator: one row per step type. `validateStep` is the
 * only entry point — it consults `Scope.allowSteps` once and dispatches into
 * `VALIDATORS`; everything below is scope-aware via the `ValidatorCtx`. The
 * expression validators live in `validate-expr.ts`, the shared call-shape /
 * string / channel helpers in `validate-step-helpers.ts`, the match validator
 * in `validate-match.ts`, and the scope/context shapes in `validate-step-ctx.ts`;
 * this file re-exports the surface `validate.ts` (and the visitor tests) consume.
 */
import type { StepDef } from "../types";
import {
  checkCondOperandRef,
  checkPlainSubjectNumeric,
  checkSubjectLeaf,
  makeImportedKindLookup,
  optionalUseMessage,
  resolveForSource,
  resolveScriptDef,
  resolveSourceInfo,
  resolveSubjectLeaf,
  validateChannelRef,
  validateCoalesce,
  validateDotFieldRefs,
  validateInlineStringCaptures,
  validateSubjectForwardConst,
} from "./validate-step-helpers";
import { validateExpr, validateNamedPromptReturnsCapture, validateStringComprehensions, validateTypedChannelSend } from "./validate-expr";
import { lookupKind, type RefTargetKind } from "./validate-ref-resolution";
import { validatePromptStepReturns } from "./validate-prompt-schema";
import {
  stripDoubleQuotes,
  validateSimpleInterpolationIdentifiers,
} from "./validate-string";
import type { ValidatorCtx } from "./validate-step-ctx";

export type { Scope, ValidatorCtx } from "./validate-step-ctx";
export { DEF_SCOPE } from "./validate-step-ctx";
export {
  localDeclName,
  localSymFromDecl,
  refCtxWithLocals,
  type LocalSym,
} from "./validate-local-decl";
export { validateMatchExpr } from "./validate-match";
export {
  ROUTE_REF_EXPECT,
  parseSchemaFieldNames,
  resolveRouteTargetParams,
  resolveDefReturnSpec,
  resolvePromptDef,
  resolveScriptDef,
  validateNoShellRedirection,
} from "./validate-step-helpers";
export { validateRef } from "./validate-ref-resolution";

type StepValidator = (s: StepDef, ctx: ValidatorCtx) => void;

const VALIDATORS: Record<StepDef["type"], StepValidator> = {
  trivia: () => {},
  // Nested declarations are validated by `validateDefTree` (their own scope /
  // sequential local visibility), never through this per-step dispatcher.
  local_decl: () => {},
  const: validateConstStep,
  return: validateReturnStep,
  send: validateSendStep,
  say: validateSayStep,
  exec: validateExecStep,
  if: validateIfStep,
  for_each: validateForEachStep,
};

/** Sole entry for per-step validation. Scope gate first, table dispatch second. */
export function validateStep(s: StepDef, ctx: ValidatorCtx): void {
  const v = (VALIDATORS as Record<string, StepValidator | undefined>)[s.type];
  if (!v) {
    const loc = (s as { loc?: { line: number; col: number } }).loc ?? { line: 0, col: 0 };
    ctx.diag.error(
      ctx.ast.filePath,
      loc.line,
      loc.col,
      "E_VALIDATE",
      `internal: no validator for step type "${(s as { type: string }).type}"`,
    );
  }
  if (!ctx.scope.allowSteps.has(s.type)) {
    const msg = ctx.scope.disallowStepMessages[s.type];
    if (msg !== undefined) {
      const loc = (s as { loc: { line: number; col: number } }).loc;
      ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", msg);
    }
    return;
  }
  v(s, ctx);
}

// -- Per-step validators ----------------------------------------------------

function validateConstStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "const") return;
  validateExpr(s.value, s.loc, "const", ctx);
}

function validateReturnStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "return") return;
  validateExpr(s.value, s.loc, "return", ctx);
}

function validateSendStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "send") return;
  validateChannelRef(s.channel, s.loc, ctx);
  validateExpr(s.value, s.loc, "send", ctx);
  validateTypedChannelSend(s.channel, s.value, s.loc, ctx);
}

function validateSayStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "say") return;
  if (s.level === "log" || s.level === "logerr" || s.level === "logwarn") {
    if (s.message.kind === "inline_script") return;
    if (s.message.kind === "literal") {
      const inner = s.message.raw;
      validateStringComprehensions(inner, s.loc, ctx, (v, loc, c) => validateExpr(v, loc, "const", c));
      validateInlineStringCaptures(inner, s.loc, ctx);
      if (ctx.scope.withPromptSchemas) {
        validateDotFieldRefs(inner, s.loc, ctx);
      }
      validateSimpleInterpolationIdentifiers(
        inner,
        ctx.ast.filePath,
        s.loc.line,
        s.loc.col,
        s.level,
        ctx.knownVars,
        ctx.scope.kind,
        ctx.scope.withPromptSchemas ? ctx.recordTypes : undefined,
        ctx.recoverBindings,
        ctx.localScripts,
      );
      return;
    }
    ctx.diag.error(
      ctx.ast.filePath,
      s.loc.line,
      s.loc.col,
      "E_VALIDATE",
      `unsupported ${s.level} message form`,
    );
  }
  if (s.message.kind !== "literal") {
    ctx.diag.error(
      ctx.ast.filePath,
      s.loc.line,
      s.loc.col,
      "E_VALIDATE",
      "fail message must be a literal string",
    );
  }
  const failInner = stripDoubleQuotes(s.message.raw);
  validateInlineStringCaptures(failInner, s.loc, ctx);
  if (ctx.scope.withPromptSchemas) {
    validateDotFieldRefs(failInner, s.loc, ctx);
  }
  validateSimpleInterpolationIdentifiers(
    failInner,
    ctx.ast.filePath,
    s.loc.line,
    s.loc.col,
    "fail",
    ctx.knownVars,
    ctx.scope.kind,
    ctx.scope.withPromptSchemas ? ctx.recordTypes : undefined,
    ctx.recoverBindings,
    ctx.localScripts,
  );
}

/**
 * Resolve which kind (`def` / `script` / `prompt`) a `run` target ref names, or
 * `undefined` when it does not resolve (the call-ref validator reports those).
 * Used by the `stdin` clause check, which is legal only on a script target.
 */
function runTargetKind(ref: string, ctx: ValidatorCtx): RefTargetKind | undefined {
  const parts = ref.split(".");
  if (parts.length === 1) {
    const name = parts[0];
    if (ctx.localScripts.has(name)) return "script";
    if (ctx.localDefs.has(name)) return "def";
    return lookupKind(ctx.ast, name);
  }
  if (parts.length === 2) {
    return makeImportedKindLookup(ctx)(parts[0], parts[1]);
  }
  return undefined;
}

/**
 * `run script(args) stdin <expr>`: legal only on a `run` of a script (named or
 * inline). Rejects a def / prompt target and `run async`; also validates the
 * stdin value string's interpolation refs like any const/exec value.
 */
/**
 * Reject a typed script (`script … returns T`) used as a pipeline producer or a
 * non-final stage: its result is a parsed record, not the byte stream a pipeline
 * feeds. The final stage is checked separately and is allowed.
 */
function rejectTypedScriptPipelineStage(
  expr: Extract<StepDef, { type: "exec" }>["body"],
  s: Extract<StepDef, { type: "exec" }>,
  ctx: ValidatorCtx,
): void {
  if (expr.kind !== "call") return;
  const script = resolveScriptDef(expr.callee.value, ctx.ast, ctx.refCtx);
  if (!script || (script.returns === undefined && script.returnsRef === undefined)) return;
  const t = script.returnsRef
    ? (script.returnsRef.alias ? `${script.returnsRef.alias}.${script.returnsRef.name}` : script.returnsRef.name)
    : script.returns;
  ctx.diag.error(
    ctx.ast.filePath,
    s.loc.line,
    s.loc.col,
    "E_VALIDATE",
    `script "${expr.callee.value}" returns ${t}; it cannot feed a pipeline`,
  );
}

function validateStdinClause(s: Extract<StepDef, { type: "exec" }>, ctx: ValidatorCtx): void {
  const stdin = s.stdin;
  if (!stdin) return;
  // Validates the producer resolves; a prompt producer is rejected here by the
  // shared call-shape check ("prompt … cannot be called as a script or def").
  validateExpr(stdin, s.loc, "const", ctx);
  // A typed script's result is a record, not a byte stream, so it cannot feed a
  // pipeline as the producer or a non-final stage (the final stage, below, is
  // allowed and yields the record).
  rejectTypedScriptPipelineStage(stdin, s, ctx);
  // Intermediate pipeline stages are consumers: each must be a script.
  for (const stage of s.stages ?? []) {
    validateExpr(stage, s.loc, "const", ctx);
    if (stage.kind === "call") {
      const kind = runTargetKind(stage.callee.value, ctx);
      if (kind !== undefined && kind !== "script") {
        ctx.diag.error(
          ctx.ast.filePath,
          s.loc.line,
          s.loc.col,
          "E_VALIDATE",
          `stdin pipeline stage requires a script; "${stage.callee.value}" is a ${kind}`,
        );
      }
    }
    rejectTypedScriptPipelineStage(stage, s, ctx);
  }
  const body = s.body;
  if (body.kind === "inline_script") return;
  if (body.kind === "call") {
    if (body.async) {
      ctx.diag.error(
        ctx.ast.filePath,
        s.loc.line,
        s.loc.col,
        "E_VALIDATE",
        "stdin is not supported with async",
      );
      return;
    }
    const kind = runTargetKind(body.callee.value, ctx);
    if (kind !== undefined && kind !== "script") {
      ctx.diag.error(
        ctx.ast.filePath,
        s.loc.line,
        s.loc.col,
        "E_VALIDATE",
        `stdin requires a script target; "${body.callee.value}" is a ${kind}`,
      );
    }
    return;
  }
  ctx.diag.error(
    ctx.ast.filePath,
    s.loc.line,
    s.loc.col,
    "E_VALIDATE",
    "stdin is only valid on a script call (named or inline)",
  );
}

function validateExecStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "exec") return;
  validateStdinClause(s, ctx);
  const body = s.body;
  if (body.kind === "prompt") {
    validateExpr(body, s.loc, "const", ctx);
    validatePromptStepReturns(body, s.captureName, ctx.ast.filePath);
    validateNamedPromptReturnsCapture(body, s.captureName, ctx);
    return;
  }
  validateExpr(body, s.loc, "exec", ctx);
}

function validateIfStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "if") return;
  if (s.operand.kind === "regex") {
    try {
      new RegExp(s.operand.source);
    } catch {
      ctx.diag.error(
        ctx.ast.filePath,
        s.loc.line,
        s.loc.col,
        "E_VALIDATE",
        `invalid regex in if condition: /${s.operand.source}/`,
      );
    }
  }
  // A `number`-typed name / field path on the right (ordering comparisons) must be a number.
  checkCondOperandRef(s.operand, s.operator, s.loc, ctx);
  const probe = { kind: "if" as const, operator: s.operator, operand: s.operand };
  // `if subject ?? default <op> operand` (optional values): validate the coalesce
  // and check the comparison against the source's definite type `T`.
  if (s.coalesce) {
    const t = validateCoalesce(s.coalesce, ctx);
    if (t) checkSubjectLeaf({ kind: "leaf", type: t, name: s.subject }, s.loc, ctx, probe);
    return;
  }
  const info = resolveSourceInfo(s.subject, ctx);
  if (info.kind === "typed" && info.optional) {
    ctx.diag.error(ctx.ast.filePath, s.loc.line, s.loc.col, "E_VALIDATE", optionalUseMessage(s.subject));
    return;
  }
  const leaf = resolveSubjectLeaf(s.subject, s.loc, ctx);
  if (leaf.kind === "leaf") {
    checkSubjectLeaf(leaf, s.loc, ctx, probe);
  } else if (leaf.kind === "plain") {
    // A bare non-record subject is a string unless it is a known `number` binding.
    checkPlainSubjectNumeric(s.subject, s.operator, s.operand, s.loc, ctx);
  }
  validateSubjectForwardConst(s.subject, s.loc, ctx);
}

function validateForEachStep(s: StepDef, ctx: ValidatorCtx): void {
  if (s.type !== "for_each") return;
  // `for x in <source> ?? <default>` (optional values): validate the coalesce; the
  // source must be an optional array and the default an assignable array.
  if (s.coalesce) {
    validateCoalesce(s.coalesce, ctx);
    return;
  }
  // `for` iterates typed arrays only: an array binding, array parameter, or a
  // dotted field whose type is `[T]` binds each element. A string, a record, an
  // optional array, a non-array field, or an unknown name is rejected, reported
  // at the source token (the name after `in`). The element type seeds the body
  // scope in `validate-def-scope.ts`, which reuses the same `resolveForSource`.
  const src = resolveForSource(s.sourceVar, ctx, ctx.knownVars);
  if (src.kind === "error") {
    ctx.diag.error(ctx.ast.filePath, s.sourceLoc.line, s.sourceLoc.col, "E_VALIDATE", src.message);
  }
}
