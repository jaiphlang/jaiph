// Validate a declaration-site parameter default (`name: T = default`, parameter
// defaults). Mirrors the fold starting-value check: the default is read by the one
// shared reader and checked assignable to the declared type through the same
// `checkLiteralAgainst` path, and a bare-name default must resolve to a name
// visible where the def is declared (a module-level const).

import type { CoalesceDefault } from "../types";
import type { TypeExpr } from "../prompt-schema";
import type { Diagnostics } from "../diagnostics";
import { checkLiteralAgainst, type LiteralTypeCtx } from "./validate-literal";
import { coalesceDefaultToExpr, foldTypeName } from "./validate-fold";

/**
 * Report an `E_VALIDATE` when a parameter's default is not assignable to its
 * declared type `paramType`, or when a bare-name default is not a known const
 * (`knownConsts`). `loc` is the def / prompt header line.
 */
export function checkParamDefault(
  diag: Diagnostics,
  filePath: string,
  paramName: string,
  d: CoalesceDefault,
  paramType: TypeExpr,
  knownConsts: Set<string>,
  litCtx: LiteralTypeCtx,
  loc: { line: number; col: number },
): void {
  if (d.kind === "name" && !knownConsts.has(d.name)) {
    diag.error(
      filePath,
      loc.line,
      loc.col,
      "E_VALIDATE",
      `parameter "${paramName}" default: unknown name "${d.name}" (use a literal or a module-level const)`,
    );
    return;
  }
  const res = checkLiteralAgainst(coalesceDefaultToExpr(d), paramType, litCtx);
  if (!res.ok) {
    diag.error(
      filePath,
      loc.line,
      loc.col,
      "E_VALIDATE",
      `parameter "${paramName}" default is not assignable to ${foldTypeName(paramType)}: ${res.message}`,
    );
  }
}
