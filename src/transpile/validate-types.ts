import type { Diagnostics } from "../diagnostics";
import type { jaiphModule } from "../types";
import { unwrapOptional, type TypeExpr } from "../prompt-schema";
import {
  buildTypeWorld,
  checkTypeDecl,
  errorAt,
  expandErrorMessage,
  expandType,
  resolveReturnsType,
  type TypeWorld,
} from "../type-world";
import type { ModuleGraph } from "./module-graph";

/** A declaration's optional `returns` spec, shared by prompts and scripts. */
export type ReturnsSpec = { returns?: TypeExpr };

// Compile-time resolution of named types: the module's `type` declarations and
// every `returns` type. The shared grammar + expander live in
// the leaf `src/type-world.ts`; this file turns an expansion failure into an
// `E_VALIDATE` diagnostic and derives a prompt's `returns` field names.

export { type TypeWorld };

export function buildWorld(graph: ModuleGraph): TypeWorld {
  return buildTypeWorld(graph.modules);
}

/** Validate a module's `type` declarations: every ref resolves, no cycles. */
export function validateTypeDecls(diag: Diagnostics, ast: jaiphModule, world: TypeWorld): void {
  for (const t of ast.types ?? []) {
    diag.capture(() => {
      const res = checkTypeDecl(t.name, t.type, ast.filePath, world);
      if (!res.ok) {
        const at = errorAt(res.error).at ?? t.loc;
        diag.error(ast.filePath, at.line, at.col, "E_VALIDATE", expandErrorMessage(res.error, t.name));
      }
    });
  }
}

/**
 * Validate a script declaration's optional `returns` (named script, `import
 * script`, or nested): it resolves to a record or a list. Every type name must
 * resolve. Errors are reported through `diag`.
 */
export function validateScriptReturns(
  diag: Diagnostics,
  spec: ReturnsSpec & { loc: { line: number; col: number } },
  filePath: string,
  world: TypeWorld,
): void {
  const res = resolveReturnsType(spec.returns, filePath, world, "script");
  if (!res.ok) diag.error(filePath, (res.at ?? spec.loc).line, (res.at ?? spec.loc).col, "E_VALIDATE", res.message);
}

/** The resolved record or list `TypeExpr` a typed script returns; `undefined` when untyped or invalid. */
export function scriptReturnsType(spec: ReturnsSpec, modulePath: string, world: TypeWorld): TypeExpr | undefined {
  const res = resolveReturnsType(spec.returns, modulePath, world, "script");
  return res.ok ? res.type : undefined;
}

/**
 * Validate a prompt's `returns` type at `loc` (named prompt or prompt step):
 * every type name resolves (unknown / non-exported → `E_VALIDATE`) and the
 * type is a record.
 */
export function validatePromptReturns(
  diag: Diagnostics,
  filePath: string,
  returns: TypeExpr,
  loc: { line: number; col: number },
  world: TypeWorld,
): void {
  const res = resolveReturnsType(returns, filePath, world, "prompt");
  if (!res.ok) diag.error(filePath, (res.at ?? loc).line, (res.at ?? loc).col, "E_VALIDATE", res.message);
}

/**
 * Top-level `returns` field names for `r.field` checks: the resolved record's
 * field names (an inline record's own names when a nested name does not
 * resolve; that failure is reported separately). `undefined` when the spec has
 * no `returns`.
 */
export function returnsFieldNames(spec: ReturnsSpec, modulePath: string, world: TypeWorld): string[] | undefined {
  if (spec.returns === undefined) return undefined;
  const t = returnsType(spec, modulePath, world) ?? spec.returns;
  return t.kind === "record" ? t.fields.map((f) => f.name) : [];
}

/**
 * The record / array / number / boolean `TypeExpr` a typed def returns, for a
 * caller's deep `r.a.b` access on `const c = typed()` (typed-records 6/11) and
 * for keeping a `number` / `boolean` result typed (the runtime binds it typed).
 * Expands any `type_ref` against `modulePath`'s type world; an optional return
 * (`T?`) yields its definite `T`. `undefined` for an untyped def, an
 * unresolvable type, or a string / enum return.
 */
export function defReturnRecordType(
  returnType: TypeExpr | undefined,
  modulePath: string,
  world: TypeWorld,
): TypeExpr | undefined {
  if (returnType === undefined) return undefined;
  const ex = expandType(unwrapOptional(returnType).type, modulePath, world);
  if (!ex.ok) return undefined;
  const t = ex.type;
  return t.kind === "record" || t.kind === "array" || (t.kind === "scalar" && t.type !== "string") ? t : undefined;
}

/**
 * The fully-resolved record `TypeExpr` of a prompt's `returns`, for deep field
 * access and enum-literal checks (type references inlined). `undefined` when
 * the spec has no `returns` or it does not resolve to a record.
 */
export function returnsType(spec: ReturnsSpec, modulePath: string, world: TypeWorld): TypeExpr | undefined {
  const res = resolveReturnsType(spec.returns, modulePath, world, "prompt");
  return res.ok ? res.type : undefined;
}
