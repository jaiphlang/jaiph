/**
 * Typed call-argument checking for typed def parameters (typed-records 7/11).
 *
 * `def apply(r: Review, note)` declares `r` as a `Review`. At every call site the
 * argument bound to `r` must be assignable to `Review` (design doc
 * "Assignability", via the shared `src/transpile/type-assign.ts` module). A data
 * record literal is checked against the parameter type contextually; a string
 * argument is `E_VALIDATE` with the "text becomes a record only through a prompt
 * or script" hint; a record argument to an untyped parameter widens to canonical
 * JSON and is allowed. An unannotated parameter is `string`, so any argument fits
 * (a record widens).
 */

import type { Diagnostics } from "../diagnostics";
import type { Arg, ChannelDef, Def, Expr, jaiphModule, MatchExprDef } from "../types";
import { unwrapOptional, type TypeExpr } from "../prompt-schema";
import { expandType, type TypeWorld } from "../type-world";
import { parseNestedCallArg } from "../parser";
import { assignable, widen, type InferType } from "./type-assign";
import {
  checkLiteralAgainst,
  inferExprType,
  inferLiteralType,
  matchArmsType,
  type InferResult,
  type LiteralTypeCtx,
} from "./validate-literal";
import type { RefResolutionContext } from "./validate-ref-resolution";
import type { ValidatorCtx } from "./validate-step-ctx";

const STRING: InferType = { kind: "scalar", type: "string" };

/** Resolve a call ref to its `Def` and the module that owns it (for `type_ref` expansion). */
function resolveCalleeDef(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): { def: Def; modulePath: string } | undefined {
  const parts = ref.split(".");
  if (parts.length === 1) {
    const nested = refCtx.localDefsByName?.get(parts[0]!);
    if (nested) return { def: nested, modulePath: ast.filePath };
    const d = ast.defs.find((w) => w.name === parts[0]);
    return d ? { def: d, modulePath: ast.filePath } : undefined;
  }
  if (parts.length === 2) {
    const importedFile = refCtx.importsByAlias.get(parts[0]!);
    if (!importedFile) return undefined;
    const d = refCtx.importedAstCache.get(importedFile)?.defs.find((w) => w.name === parts[1]);
    return d ? { def: d, modulePath: importedFile } : undefined;
  }
  return undefined;
}

/** Display name of a declared (unexpanded) type, as the error reads (`Review`, `[string]`). */
function typeName(t: TypeExpr): string {
  if (t.kind === "type_ref") return t.alias !== undefined ? `${t.alias}.${t.name}` : t.name;
  if (t.kind === "scalar") return t.type;
  if (t.kind === "array") return `[${typeName(t.element)}]`;
  if (t.kind === "enum") return t.values.map((v) => `"${v}"`).join(" | ");
  return "an object";
}

function isStringSource(t: InferType): boolean {
  return t.kind === "string_lit" || t.kind === "enum" || (t.kind === "scalar" && t.type === "string");
}

/** Infer a call argument's static type the way the shared assignability check sees it. */
function inferArgType(arg: Arg, litCtx: LiteralTypeCtx): InferResult {
  if (arg.kind === "record_lit") return inferLiteralType(arg.value, litCtx);
  if (arg.kind === "coalesce") return inferExprType({ kind: "coalesce", coalesce: arg.coalesce }, litCtx);
  if (arg.kind === "var") return inferExprType({ kind: "literal", raw: arg.name }, litCtx);
  // A literal arg that is itself a nested call resolves to that call's declared
  // result type (`apply(review(diff))`); otherwise it is classified as literal text.
  const nested = parseNestedCallArg(arg.raw);
  if (nested && nested.kind === "call") {
    const t = litCtx.resolveCallType(nested.ref);
    return { ok: true, type: t ? widen(t) : STRING };
  }
  return inferExprType({ kind: "literal", raw: arg.raw }, litCtx);
}

/**
 * Check each argument bound to a typed parameter of `ref`. Untyped parameters are
 * skipped (a record widens to a string). Arity errors and unresolvable parameter
 * types are reported elsewhere, so this only checks positions that have both an
 * argument and a resolvable declared type.
 */
export function validateTypedCallArgs(
  ref: string,
  args: Arg[] | undefined,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  if (ctx.resolveCallType === undefined || ctx.resolvePromptType === undefined) return;
  const resolved = resolveCalleeDef(ref, ctx.ast, ctx.refCtx);
  if (!resolved || resolved.def.paramTypes === undefined) return;
  const { def, modulePath } = resolved;
  const list = args ?? [];
  const litCtx: LiteralTypeCtx = {
    recordTypes: ctx.recordTypes,
    optionalTypes: ctx.optionalTypes,
    resolveCallType: ctx.resolveCallType,
    resolvePromptType: ctx.resolvePromptType,
  };
  def.params.forEach((pname, i) => {
    const slot = def.paramTypes![pname];
    if (slot === undefined || i >= list.length) return;
    const declared = unwrapOptional(slot).type;
    const expanded = expandType(declared, modulePath, ctx.typeWorld);
    if (!expanded.ok) return;
    checkOneArg(list[i]!, declared, expanded.type, pname, def.name, loc, litCtx, ctx);
  });
}

function checkOneArg(
  arg: Arg,
  declared: TypeExpr,
  target: TypeExpr,
  pname: string,
  defName: string,
  loc: { line: number; col: number },
  litCtx: LiteralTypeCtx,
  ctx: ValidatorCtx,
): void {
  const name = typeName(declared);
  const report = (message: string) =>
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);

  if (arg.kind === "record_lit") {
    // A data record / array literal is checked against the parameter type field
    // by field, keeping the exact field path in the message.
    const res = checkLiteralAgainst(arg.value, target, litCtx);
    if (!res.ok) report(`argument "${pname}" of "${defName}" is not assignable to ${name}: ${res.message}`);
    return;
  }

  const inferred = inferArgType(arg, litCtx);
  if (!inferred.ok) {
    report(`argument "${pname}" of "${defName}" is not assignable to ${name}: ${inferred.message}`);
    return;
  }
  const res = assignable(inferred.type, target);
  if (res.ok) return;
  if (isStringSource(inferred.type) && target.kind === "record") {
    report(
      `argument "${pname}" of "${defName}" is ${name}, got string; text becomes a record only through a prompt or script that declares returns ${name}`,
    );
    return;
  }
  report(`argument "${pname}" of "${defName}" is not assignable to ${name}: ${res.message}`);
}

/** Resolve a channel ref (local `name` or imported `alias.name`) to its payload type + owning module. */
function resolveChannelPayload(
  channel: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): { declared: TypeExpr; modulePath: string } | undefined {
  const dot = channel.indexOf(".");
  if (dot < 0) {
    const ch = ast.channels.find((c) => c.name === channel);
    return ch?.payloadType !== undefined ? { declared: ch.payloadType, modulePath: ast.filePath } : undefined;
  }
  const importedFile = refCtx.importsByAlias.get(channel.slice(0, dot));
  if (!importedFile) return undefined;
  const ch = refCtx.importedAstCache.get(importedFile)?.channels.find((c) => c.name === channel.slice(dot + 1));
  return ch?.payloadType !== undefined ? { declared: ch.payloadType, modulePath: importedFile } : undefined;
}

/**
 * Check a `send <value> -> channel` payload against a typed channel's payload type
 * (typed-records 9/11). An untyped channel is skipped (the record widens to
 * canonical JSON, as today). A data record / array literal is checked against the
 * type field by field; any other value is inferred and run through the shared
 * {@link assignable} check. A string payload into a record channel is `E_VALIDATE`
 * with the "text becomes a record only through a prompt or script" hint.
 */
export function validateTypedChannelSend(
  channel: string,
  value: Expr,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  if (ctx.resolveCallType === undefined || ctx.resolvePromptType === undefined) return;
  const resolved = resolveChannelPayload(channel, ctx.ast, ctx.refCtx);
  if (!resolved) return; // untyped channel (or unknown; reported by validateChannelRef)
  const expanded = expandType(resolved.declared, resolved.modulePath, ctx.typeWorld);
  if (!expanded.ok) return; // the channel declaration reports its own resolution error
  const target = expanded.type;
  const name = typeName(resolved.declared);
  const dot = channel.indexOf(".");
  const bare = dot >= 0 ? channel.slice(dot + 1) : channel;
  const litCtx: LiteralTypeCtx = {
    recordTypes: ctx.recordTypes,
    optionalTypes: ctx.optionalTypes,
    resolveCallType: ctx.resolveCallType,
    resolvePromptType: ctx.resolvePromptType,
  };
  const report = (message: string) => ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", message);

  if (value.kind === "record_lit" || value.kind === "array_lit") {
    const res = checkLiteralAgainst(value, target, litCtx);
    if (!res.ok) report(`channel "${bare}" carries ${name}, but the payload is not assignable: ${res.message}`);
    return;
  }
  const inferred = inferExprType(value, litCtx);
  if (!inferred.ok) {
    report(`channel "${bare}" carries ${name}, but the payload is not assignable: ${inferred.message}`);
    return;
  }
  const res = assignable(inferred.type, target);
  if (res.ok) return;
  if (isStringSource(inferred.type) && target.kind === "record") {
    report(
      `channel "${bare}" carries ${name}, got string; text becomes a record only through a prompt or script that declares returns ${name}`,
    );
    return;
  }
  report(`channel "${bare}" carries ${name}, but the payload is not assignable: ${res.message}`);
}

/**
 * Check each route target of a typed channel (typed-records 9/11): its first
 * parameter must accept the channel's payload type. An untyped first parameter
 * receives canonical JSON and is allowed; a typed first parameter of a different
 * type is `E_VALIDATE`. Unknown targets and route arity are reported elsewhere.
 */
export function validateChannelRoutePayloads(
  ch: ChannelDef,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
  world: TypeWorld,
  diag: Diagnostics,
): void {
  if (ch.payloadType === undefined || !ch.routes) return;
  const expandedPayload = expandType(ch.payloadType, ast.filePath, world);
  if (!expandedPayload.ok) return;
  const payloadSource = widen(expandedPayload.type);
  const payloadName = typeName(ch.payloadType);
  for (const route of ch.routes) {
    const target = resolveCalleeDef(route.value, ast, refCtx);
    const firstParam = target?.def.params[0];
    if (!target || firstParam === undefined) continue;
    const slot = target.def.paramTypes?.[firstParam];
    if (slot === undefined) continue; // untyped first parameter receives canonical JSON
    const declared = unwrapOptional(slot).type;
    const expandedParam = expandType(declared, target.modulePath, world);
    if (!expandedParam.ok) continue; // the def's own parameter validation reports it
    if (assignable(payloadSource, expandedParam.type).ok) continue;
    diag.error(
      ast.filePath,
      route.loc.line,
      route.loc.col,
      "E_VALIDATE",
      `route target "${route.value}" first parameter "${firstParam}" is ${typeName(declared)}, but channel "${ch.name}" carries ${payloadName}`,
    );
  }
}

/**
 * A `match` used as a value has the common type of its arms (`fail` arms aside):
 * arms of records with different shapes, or a record next to a string, are
 * `E_VALIDATE` naming the first arm that does not fit.
 */
export function validateMatchArmTypes(m: MatchExprDef, ctx: ValidatorCtx): void {
  if (ctx.resolveCallType === undefined || ctx.resolvePromptType === undefined) return;
  const litCtx: LiteralTypeCtx = {
    recordTypes: ctx.recordTypes,
    optionalTypes: ctx.optionalTypes,
    resolveCallType: ctx.resolveCallType,
    resolvePromptType: ctx.resolvePromptType,
  };
  const mismatch = matchArmsType(m, litCtx).mismatch;
  if (mismatch) ctx.diag.error(ctx.ast.filePath, mismatch.loc.line, mismatch.loc.col, "E_VALIDATE", mismatch.message);
}
