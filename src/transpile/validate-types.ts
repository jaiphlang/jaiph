import type { Diagnostics } from "../diagnostics";
import type { jaiphModule, TypeRef } from "../types";
import { parseReturnsSchema, schemaFieldNames, type TypeExpr } from "../prompt-schema";
import {
  buildTypeWorld,
  checkTypeDecl,
  expandErrorMessage,
  expandType,
  resolveReturnsRef,
  type TypeWorld,
} from "../type-world";
import type { ModuleGraph } from "./module-graph";

/** A declaration's optional `returns` spec, shared by prompts and scripts. */
export type ReturnsSpec = { returns?: string; returnsRef?: TypeRef };

// Compile-time resolution of named types: the module's `type` declarations and
// every `returns <TypeName>` reference. The shared grammar + expander live in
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
        diag.error(ast.filePath, t.loc.line, t.loc.col, "E_VALIDATE", expandErrorMessage(res.error, t.name));
      }
    });
  }
}

/**
 * Validate a script declaration's optional `returns` (named script, `import
 * script`, or nested): a `"{ … }"` schema is checked for shape; a `returns
 * <TypeName>` reference must resolve and name a record. Mirrors a prompt's
 * `returns` rules. Errors are reported through `diag`.
 */
export function validateScriptReturns(
  diag: Diagnostics,
  spec: ReturnsSpec & { loc: { line: number; col: number } },
  filePath: string,
  world: TypeWorld,
): void {
  if (spec.returns !== undefined) {
    const parsed = parseReturnsSchema(spec.returns);
    if (!parsed.ok) {
      diag.error(filePath, spec.loc.line, spec.loc.col, parsed.code, parsed.message);
    }
  }
  if (spec.returnsRef !== undefined) {
    validateReturnsRef(diag, filePath, spec.returnsRef, spec.loc, world);
  }
}

/**
 * Validate a prompt's `returns <TypeName>` reference at `loc`: the type resolves
 * (unknown / non-exported → `E_VALIDATE`) and names a record, matching the
 * `returns "{ … }"` rule that a schema is a record at the top level.
 */
export function validateReturnsRef(
  diag: Diagnostics,
  filePath: string,
  ref: TypeRef,
  loc: { line: number; col: number },
  world: TypeWorld,
): void {
  const res = resolveReturnsRef(ref, filePath, world);
  const label = ref.alias !== undefined ? `${ref.alias}.${ref.name}` : ref.name;
  if (!res.ok) {
    diag.error(filePath, loc.line, loc.col, "E_VALIDATE", expandErrorMessage(res.error, ref.name));
    return;
  }
  if (res.type.kind !== "record") {
    diag.error(filePath, loc.line, loc.col, "E_VALIDATE", `returns type "${label}" must be a record`);
  }
}

/**
 * Top-level `returns` field names for `r.field` checks: the parsed field names of
 * a `returns "{ … }"` schema, or the resolved record fields of a `returns
 * <TypeName>`. `undefined` when the spec has no `returns`.
 */
export function returnsFieldNames(
  spec: { returns?: string; returnsRef?: TypeRef },
  modulePath: string,
  world: TypeWorld,
): string[] | undefined {
  if (spec.returns !== undefined) return schemaFieldNames(spec.returns);
  if (spec.returnsRef !== undefined) {
    const res = resolveReturnsRef(spec.returnsRef, modulePath, world);
    return res.ok && res.type.kind === "record" ? res.type.fields.map((f) => f.name) : [];
  }
  return undefined;
}

/**
 * The record / array `TypeExpr` a typed def returns, for a caller's deep
 * `r.a.b` access on `const c = typed()` (typed-records 6/11). Expands any
 * `type_ref` against `modulePath`'s type world. `undefined` for an untyped def,
 * an unresolvable type, or a scalar / enum return (which has no fields to walk).
 */
export function defReturnRecordType(
  returnType: TypeExpr | undefined,
  modulePath: string,
  world: TypeWorld,
): TypeExpr | undefined {
  if (returnType === undefined) return undefined;
  const ex = expandType(returnType, modulePath, world);
  if (!ex.ok) return undefined;
  return ex.type.kind === "record" || ex.type.kind === "array" ? ex.type : undefined;
}

/**
 * The fully-resolved record `TypeExpr` of a prompt's `returns`, for deep field
 * access and enum-literal checks: the parsed `returns "{ … }"` schema, or the
 * expanded `returns <TypeName>` (type references inlined). `undefined` when the
 * spec has no `returns` or (defensively) does not resolve to a record.
 */
export function returnsType(
  spec: { returns?: string; returnsRef?: TypeRef },
  modulePath: string,
  world: TypeWorld,
): TypeExpr | undefined {
  if (spec.returns !== undefined) {
    const parsed = parseReturnsSchema(spec.returns);
    return parsed.ok ? { kind: "record", fields: parsed.fields } : undefined;
  }
  if (spec.returnsRef !== undefined) {
    const res = resolveReturnsRef(spec.returnsRef, modulePath, world);
    return res.ok && res.type.kind === "record" ? res.type : undefined;
  }
  return undefined;
}
