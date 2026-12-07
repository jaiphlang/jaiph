// Field-reference validation for record / array literals in a `const` / `return`
// value (typed-records 5/11). Split out of `validate-expr.ts` (analyzability line
// cap). Nested literals recurse, producing field values go through the normal
// call / prompt / match validation (passed in as `validateValue` to avoid an
// import cycle with `validate-expr`), and a data field's reference — a bare /
// dotted identifier, or a `${…}` inside a string — is checked against the scope.

import type { Expr } from "../types";
import { classifyLiteralField } from "../literal-field";
import { validateDottedRef } from "./validate-field-path";
import { validateDotFieldRefs, validateInlineStringCaptures } from "./validate-step-helpers";
import { validateSimpleInterpolationIdentifiers } from "./validate-string";
import type { ValidatorCtx } from "./validate-step-ctx";

export { validateTypedCallArgs, validateTypedChannelSend } from "./validate-call-params";
export { validateComprehension } from "./validate-comprehension";

/** Validate a record / array literal's field references. */
export function validateLiteralRefs(
  expr: Extract<Expr, { kind: "record_lit" | "array_lit" }>,
  stepLoc: { line: number; col: number },
  ctx: ValidatorCtx,
  validateValue: (v: Expr, loc: { line: number; col: number }, ctx: ValidatorCtx) => void,
): void {
  const values = expr.kind === "record_lit" ? expr.fields.map((f) => f.value) : expr.elements;
  for (const v of values) validateFieldValue(v, stepLoc, ctx, validateValue);
}

function validateFieldValue(
  v: Expr,
  stepLoc: { line: number; col: number },
  ctx: ValidatorCtx,
  validateValue: (v: Expr, loc: { line: number; col: number }, ctx: ValidatorCtx) => void,
): void {
  if (v.kind === "record_lit" || v.kind === "array_lit") {
    validateLiteralRefs(v, stepLoc, ctx, validateValue);
    return;
  }
  if (v.kind === "call" || v.kind === "inline_script" || v.kind === "prompt" || v.kind === "match" || v.kind === "comprehension") {
    // Producing field value (incl. a comprehension) — validate like a `const` RHS.
    validateValue(v, stepLoc, ctx);
    return;
  }
  if (v.kind === "coalesce") {
    // `<path> ?? <default>` field value (optional values) — validate the coalesce
    // (rule 4/5: source must be optional, default assignable to its definite type).
    validateValue(v, stepLoc, ctx);
    return;
  }
  if (v.kind !== "literal") return;
  const cls = classifyLiteralField(v.raw);
  if (!cls) return;
  if (cls.kind === "string") {
    validateInlineStringCaptures(cls.inner, stepLoc, ctx);
    if (ctx.scope.withPromptSchemas) validateDotFieldRefs(cls.inner, stepLoc, ctx);
    validateSimpleInterpolationIdentifiers(
      cls.inner,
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
    return;
  }
  if (cls.kind === "ref") {
    if (cls.path.includes(".")) {
      validateDottedRef(cls.path, stepLoc, ctx, "slot");
    } else if (!ctx.knownVars.has(cls.path) && !ctx.recoverBindings?.has(cls.path)) {
      ctx.diag.error(
        ctx.ast.filePath,
        stepLoc.line,
        stepLoc.col,
        "E_VALIDATE",
        `unknown identifier "${cls.path}" in record literal; declare it with "const", use a capture, or add a def parameter`,
      );
    }
  }
}
