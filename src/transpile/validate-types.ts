import type { Diagnostics } from "../diagnostics";
import type { jaiphModule, TypeRef } from "../types";
import { parseReturnsSchema, schemaFieldNames, type TypeExpr } from "../prompt-schema";
import {
  buildTypeWorld,
  checkTypeDecl,
  expandErrorMessage,
  resolveReturnsRef,
  type TypeWorld,
} from "../type-world";
import type { ModuleGraph } from "./module-graph";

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
