// Field-reference validation for record / array literals in a `const` / `return`
// value (typed-records 5/11). Split out of `validate-expr.ts` (analyzability line
// cap). Nested literals recurse, producing field values go through the normal
// call / prompt / match validation (passed in as `validateValue` to avoid an
// import cycle with `validate-expr`), and a data field's reference — a bare /
// dotted identifier, or a `${…}` inside a string — is checked against the scope.

import type { Expr } from "../types";
import { parseStringComprehension, scanStringComprehensions } from "../parser";
import { Diagnostics, diagnosticFromThrown } from "../diagnostics";
import { classifyLiteralField } from "../literal-field";
import { validateDottedRef } from "./validate-field-path";
import { validateDotFieldRefs, validateInlineStringCaptures } from "./validate-step-helpers";
import { validateSimpleInterpolationIdentifiers } from "./validate-string";
import { validateComprehension, validateCondition } from "./validate-comprehension";
import type { ValidatorCtx } from "./validate-step-ctx";

export { validateMatchArmTypes, validateTypedCallArgs, validateTypedChannelSend } from "./validate-call-params";
export { validateComprehension, validateCondition };

type ValidateValue = (v: Expr, loc: { line: number; col: number }, ctx: ValidatorCtx) => void;

/**
 * Validate every `${[ … ].join(";")}` comprehension interpolation in string content:
 * each inner comprehension is parsed and type-checked exactly like a bracket
 * comprehension (source is an array, element / filter refs resolve), and a bare-name
 * join separator must be a known binding. Fragment-relative errors from the parsed
 * comprehension are re-reported at the step location, like any in-string `${r.field}`
 * ref error. `validateValue` is the value dispatcher (injected to avoid a cycle).
 */
export function validateStringComprehensions(
  inner: string,
  stepLoc: { line: number; col: number },
  ctx: ValidatorCtx,
  validateValue: ValidateValue,
): void {
  for (const m of scanStringComprehensions(inner)) {
    let parsed: ReturnType<typeof parseStringComprehension>;
    try {
      parsed = parseStringComprehension(m.inner, ctx.ast.filePath);
    } catch (err) {
      const d = diagnosticFromThrown(err);
      if (!d) throw err;
      ctx.diag.error(ctx.ast.filePath, stepLoc.line, stepLoc.col, d.code, d.message);
    }
    if (parsed!.expr.kind === "comprehension") {
      const sub = new Diagnostics();
      const expr = parsed!.expr;
      sub.capture(() => validateComprehension(expr, { ...ctx, diag: sub }, validateValue));
      const first = sub.errors[0];
      if (first) ctx.diag.error(ctx.ast.filePath, stepLoc.line, stepLoc.col, first.code, first.message);
    }
    const suffix = parsed!.suffix;
    if (suffix.kind === "join" && suffix.sepIsName && !ctx.knownVars.has(suffix.sep) && !ctx.recoverBindings?.has(suffix.sep)) {
      ctx.diag.error(
        ctx.ast.filePath,
        stepLoc.line,
        stepLoc.col,
        "E_VALIDATE",
        `unknown identifier "${suffix.sep}" used as join separator; declare it with "const", use a capture, or add a def parameter`,
      );
    }
  }
}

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
