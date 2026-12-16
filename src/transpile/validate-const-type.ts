// Value-against-type checks shared by the def walk and the module level: the
// annotated / literal `const` typing (`constLiteralType`), the typed-def `return`
// check, and module-level record / array const typing. Split out of
// `validate-def-scope.ts` (analyzability line cap) so a def-level
// `const name: T = value` and a module-level `const roster: [Tier] = [ … ]` share
// one implementation.

import type { Diagnostics } from "../diagnostics";
import type { Expr, jaiphModule, MatchExprDef, SourceLoc, StepDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
// Re-exported so `validate-def-scope.ts` reaches it through an already-imported module (fan-out cap).
export { unwrapOptional } from "../prompt-schema";
import { errorAt, expandType, expandErrorMessage, type TypeWorld } from "../type-world";
import { classifyLiteralField } from "../literal-field";
import { parseFieldPath } from "../field-path";
import { checkLiteralAgainst, inferExprType, inferLiteralType, matchArmsType, toTypeExpr, type LiteralTypeCtx } from "./validate-literal";
import { validateSimpleInterpolationIdentifiers } from "./validate-string";

/** The fields of a `const` the annotation check reads (a def-level step or a module const). */
interface ConstShape {
  name: string;
  value: Expr;
  annotation?: TypeExpr;
  loc: SourceLoc;
}

/** Display name of an annotation type (`Review`, `lib.Review`, or its shape). */
export function annotationName(t: TypeExpr): string {
  if (t.kind === "type_ref") return t.alias !== undefined ? `${t.alias}.${t.name}` : t.name;
  if (t.kind === "scalar") return t.type;
  if (t.kind === "array") return `[${annotationName(t.element)}]`;
  if (t.kind === "enum") return t.values.map((v) => `"${v}"`).join(" | ");
  if (t.kind === "optional") return annotationName(t.type);
  return "the declared type";
}

/**
 * Check a `const name: T = value` against its declared type and return the
 * resolved type to bind under `name`, or `undefined` on an error (already
 * reported). A string value for a record type carries the "text becomes a record
 * only through a prompt or script" hint from the design doc.
 */
function checkAnnotatedConst(
  diag: Diagnostics,
  filePath: string,
  s: ConstShape,
  litCtx: LiteralTypeCtx,
  typeWorld: TypeWorld,
): TypeExpr | undefined {
  const annotation = s.annotation!;
  const expanded = expandType(annotation, filePath, typeWorld);
  if (!expanded.ok) {
    const at = errorAt(expanded.error).at ?? s.loc;
    diag.error(filePath, at.line, at.col, "E_VALIDATE", expandErrorMessage(expanded.error, annotationName(annotation)));
    return undefined;
  }
  const expandedType = expanded.type;
  const res = checkLiteralAgainst(s.value, expandedType, litCtx);
  if (!res.ok) {
    const name = annotationName(annotation);
    // A plain-string value for a record type gets the "text becomes a record …" hint.
    const topInfer = inferExprType(s.value, litCtx);
    const isString =
      topInfer.ok && ((topInfer.type.kind === "scalar" && topInfer.type.type === "string") || topInfer.type.kind === "string_lit");
    const message = isString && expandedType.kind === "record"
      ? `"${s.name}" is ${name}, got string; text becomes a record only through a prompt or script that declares returns ${name}`
      : `"${s.name}" is not assignable to ${name}: ${res.message}`;
    diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", message);
  }
  return expandedType;
}

/**
 * The type a `const` binds when it is annotated (`const r: T = value`, checked for
 * assignability; binds `T`) or its value is a record / array literal or a
 * comprehension (its inferred anonymous type). `undefined` when an error was
 * reported: an unassignable value, an uninferable literal, or an unannotated `[]`.
 */
export function constLiteralType(
  diag: Diagnostics,
  filePath: string,
  s: ConstShape,
  litCtx: LiteralTypeCtx,
  typeWorld: TypeWorld,
): TypeExpr | undefined {
  if (s.annotation !== undefined) return checkAnnotatedConst(diag, filePath, s, litCtx, typeWorld);
  const inferred = inferLiteralType(s.value, litCtx);
  if (!inferred.ok) {
    const loc = inferred.loc ?? s.loc;
    diag.error(filePath, loc.line, loc.col, "E_VALIDATE", inferred.message);
    return undefined;
  }
  if (inferred.type.kind === "empty_array") {
    // An unannotated `[]` has no element type to infer.
    diag.error(filePath, s.loc.line, s.loc.col, "E_VALIDATE", `annotate it: const ${s.name}: [string] = []`);
    return undefined;
  }
  return toTypeExpr(inferred.type);
}

/** The record / array / number / boolean type a `const r = match … { … }` binds (its arms' common type), else undefined. */
export function matchRecordType(m: MatchExprDef, litCtx: LiteralTypeCtx): TypeExpr | undefined {
  const t = toTypeExpr(matchArmsType(m, litCtx).type);
  return t.kind === "record" || t.kind === "array" || (t.kind === "scalar" && t.type !== "string") ? t : undefined;
}

/**
 * Check one typed-def `return` against the declared type `target`. A plain-string
 * return for a record type gets the "text becomes a record only through a prompt
 * or script" hint; a wrong-shape record names the first differing field (through
 * the shared assignability message).
 */
export function checkTypedReturn(
  diag: Diagnostics,
  filePath: string,
  defName: string,
  typeName: string,
  s: Extract<StepDef, { type: "return" }>,
  target: TypeExpr,
  litCtx: LiteralTypeCtx,
): void {
  const res = checkLiteralAgainst(s.value, target, litCtx);
  if (res.ok) return;
  const topInfer = inferExprType(s.value, litCtx);
  const isString =
    topInfer.ok &&
    ((topInfer.type.kind === "scalar" && topInfer.type.type === "string") || topInfer.type.kind === "string_lit");
  const message =
    isString && target.kind === "record"
      ? `def "${defName}" returns ${typeName}, got string; text becomes a record only through a prompt or script that declares returns ${typeName}`
      : `def "${defName}" returns ${typeName}: ${res.message}`;
  const loc = s.value.kind === "record_lit" || s.value.kind === "array_lit" ? s.value.loc : s.loc;
  diag.error(filePath, loc.line, loc.col, "E_VALIDATE", message);
}

/**
 * An untyped def returns text, so a bare number / `true` / `false` `return`
 * (stored verbatim, like a typed `const v: number = 3`) needs a declared
 * `: number` / `: boolean` return type; this also keeps a bash-style `return 0`
 * from passing silently.
 */
export function checkUntypedScalarReturn(
  diag: Diagnostics,
  filePath: string,
  defName: string,
  s: Extract<StepDef, { type: "return" }>,
): void {
  if (s.value.kind !== "literal") return;
  const cls = classifyLiteralField(s.value.raw);
  if (cls?.kind !== "number" && cls?.kind !== "boolean") return;
  diag.error(
    filePath,
    s.loc.line,
    s.loc.col,
    "E_VALIDATE",
    `def "${defName}" has no return type, so return ${s.value.raw} needs one: def ${defName}(…): ${cls.kind}; or return "${s.value.raw}" for text`,
  );
}

/**
 * Type every module-level record / array literal const (`const roster: [Tier] = [ … ]`)
 * in declaration order and return name → type. An annotated const is checked for
 * assignability and bound to its annotation; an unannotated one gets the literal's
 * inferred type. A reference inside the literal (a bare / dotted value or a `${…}`
 * in a string) must name a module const declared earlier. Errors are collected on
 * `diag`; a const whose type cannot be resolved is left out of the map.
 */
export function moduleConstTypes(diag: Diagnostics, ast: jaiphModule, typeWorld: TypeWorld): Map<string, TypeExpr> {
  const types = new Map<string, TypeExpr>();
  const earlier = new Set<string>();
  const litCtx: LiteralTypeCtx = {
    recordTypes: types,
    resolveCallType: () => undefined,
    resolvePromptType: () => undefined,
  };
  for (const decl of ast.envDecls ?? []) {
    const literal = decl.literal;
    if (literal !== undefined) {
      diag.capture(() => {
        checkModuleLiteralRefs(diag, ast.filePath, literal, decl.loc, earlier);
        const s: ConstShape = { name: decl.name, value: literal, annotation: decl.annotation, loc: decl.loc };
        const bound = constLiteralType(diag, ast.filePath, s, litCtx, typeWorld);
        if (bound !== undefined) types.set(decl.name, bound);
      });
    }
    earlier.add(decl.name);
  }
  return types;
}

/** Every reference in a module-level literal must name an earlier module const. */
function checkModuleLiteralRefs(
  diag: Diagnostics,
  filePath: string,
  value: Expr,
  loc: SourceLoc,
  earlier: Set<string>,
): void {
  if (value.kind === "record_lit") {
    for (const f of value.fields) checkModuleLiteralRefs(diag, filePath, f.value, f.loc, earlier);
    return;
  }
  if (value.kind === "array_lit") {
    for (const e of value.elements) checkModuleLiteralRefs(diag, filePath, e, loc, earlier);
    return;
  }
  if (value.kind !== "literal") return;
  const cls = classifyLiteralField(value.raw);
  if (cls?.kind === "ref") {
    const base = parseFieldPath(cls.path).base;
    if (!earlier.has(base)) {
      diag.error(
        filePath,
        loc.line,
        loc.col,
        "E_VALIDATE",
        `unknown identifier "${base}" in module const; a module const may only reference module consts declared before it`,
      );
    }
  } else if (cls?.kind === "string" && cls.interpolated) {
    validateSimpleInterpolationIdentifiers(cls.inner, filePath, loc.line, loc.col, "module const", earlier, "def");
  }
}
