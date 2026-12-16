// Compile-time validation of `<source> ?? <default>` (optional values). Shared by
// every position a coalesce can appear: a `coalesce` Expr (`const` / `return` /
// `send` / `say` / `stdin`), a `coalesce` call Arg, and an `if` / `for` / match
// subject's `coalesce`. Enforces rules 4 and 5:
//   - the source must be optional (`T?`), else `"<path>" is never missing; …`;
//   - the default must be assignable to the source's declared type `T`, with the
//     usual message prefixed `default for "<path>": `. Inside `${…}` the result
//     is text, so a default there is not checked against `T`.
// Returns the source's definite type `T` so the caller (e.g. `if` enum checks)
// can treat the coalesce as a definite value.

import type { Coalesce, CoalesceDefault, Expr } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { STRING_COALESCE_SRC } from "../field-path";
import { optionalUseMessage, resolveSourceInfo } from "./validate-field-path";
import { checkLiteralAgainst, type LiteralTypeCtx } from "./validate-literal";
import type { ValidatorCtx } from "./validate-step-ctx";

/** A `${path ?? default}` coalesce interpolation inside a string (optional values). */
const STRING_COALESCE_RE = new RegExp(STRING_COALESCE_SRC, "g");
/** A bare `${name}` interpolation (no field path), for the optional-use check. */
const BARE_INTERP_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function litCtxOf(ctx: ValidatorCtx): LiteralTypeCtx {
  return {
    recordTypes: ctx.recordTypes,
    optionalTypes: ctx.optionalTypes,
    resolveCallType: ctx.resolveCallType ?? (() => undefined),
    resolvePromptType: ctx.resolvePromptType ?? (() => undefined),
  };
}

/** Turn a parsed `??` default into the `Expr` the shared assignability check reads. */
function defaultExpr(def: CoalesceDefault): Expr {
  if (def.kind === "literal") return { kind: "literal", raw: def.raw };
  if (def.kind === "name") return { kind: "literal", raw: def.name };
  return def.value;
}

/**
 * Validate a coalesce and return the source's definite type `T` (or `undefined`
 * when the source could not be resolved). Emits rule-4 / rule-5 diagnostics at the
 * `??` column.
 */
export function validateCoalesce(coalesce: Coalesce, ctx: ValidatorCtx, inString = false): TypeExpr | undefined {
  const file = ctx.ast.filePath;
  const { line, col } = coalesce.opLoc;
  const info = resolveSourceInfo(coalesce.source, ctx);
  if (info.kind === "error") {
    ctx.diag.error(file, coalesce.sourceLoc.line, coalesce.sourceLoc.col, "E_VALIDATE", info.message);
    return undefined;
  }
  if (info.kind === "plain") {
    // A definite (non-record) binding is never missing — `??` is dead code (rule 4).
    ctx.diag.error(file, line, col, "E_VALIDATE", `"${coalesce.source}" is never missing; remove ?? and its default`);
    return undefined;
  }
  const srcType = info.type;
  if (!info.optional) {
    // A definite typed value is never missing either (rule 4).
    ctx.diag.error(file, line, col, "E_VALIDATE", `"${coalesce.source}" is never missing; remove ?? and its default`);
    return srcType;
  }
  checkCoalesceDefault(coalesce, srcType, ctx, inString);
  return info.type;
}

/**
 * Rule 5 for a coalesce whose source is optional with definite type `srcType`: a
 * bare-name default must name an in-scope binding, and (outside a string
 * interpolation, where the value is only printed) the default must be assignable
 * to `srcType`. Shared with a `f(x) ?? <default>` condition subject.
 */
export function checkCoalesceDefault(coalesce: Coalesce, srcType: TypeExpr, ctx: ValidatorCtx, inString = false): void {
  const file = ctx.ast.filePath;
  const { line, col } = coalesce.opLoc;
  if (coalesce.default.kind === "name") {
    const name = coalesce.default.name;
    const known = ctx.knownVars.has(name) || ctx.recordTypes.has(name) || ctx.optionalTypes?.has(name);
    if (!known) {
      ctx.diag.error(file, line, col, "E_VALIDATE", `default for "${coalesce.source}": unknown name "${name}"`);
      return;
    }
  }
  if (inString) return;
  const res = checkLiteralAgainst(defaultExpr(coalesce.default), srcType, litCtxOf(ctx));
  if (!res.ok) {
    ctx.diag.error(file, line, col, "E_VALIDATE", `default for "${coalesce.source}": ${res.message}`);
  }
}

/**
 * Validate every `${path ?? default}` inside a string as a coalesce and flag a
 * bare `${name}` naming an optional binding (optional values). Returns `content`
 * with the coalesce forms blanked (equal-length spaces) so the caller's dot-field
 * scan does not mistake a coalesced ref for a bare optional use.
 */
export function validateStringOptionals(
  content: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): string {
  const stripped = content.replace(STRING_COALESCE_RE, (whole, path: string, strInner: string | undefined, lit: string | undefined, name: string | undefined) => {
    const def: CoalesceDefault =
      strInner !== undefined
        ? { kind: "literal", raw: `"${strInner}"` }
        : lit !== undefined
          ? { kind: "literal", raw: lit }
          : { kind: "name", name: name! };
    validateCoalesce({ source: path, sourceLoc: loc, opLoc: loc, default: def }, ctx, true);
    return " ".repeat(whole.length);
  });
  for (const m of stripped.matchAll(BARE_INTERP_RE)) {
    if (ctx.optionalTypes?.has(m[1]!)) {
      ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", optionalUseMessage(m[1]!));
    }
  }
  return stripped;
}
