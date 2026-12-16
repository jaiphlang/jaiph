// Static typing of the string-splitting path hops `.lines()` / `.split(sep)`
// (the inverse of `.join`). Split out of `validate-field-path.ts` (analyzability
// line cap); `walkFieldPath` calls `splitHopType` for each such hop, and the
// source resolvers use `plainRoot` / `pathRoot` for a plain string base.

import { splitsBaseText, type PathHop } from "../field-path";
import type { TypeExpr } from "../prompt-schema";

const STRING: TypeExpr = { kind: "scalar", type: "string" };
const STRING_LIST: TypeExpr = { kind: "array", element: STRING };

/** "a number" / "a record" / "an array; …" — what a non-string `.lines()` / `.split` receiver is. */
function typeDescription(type: TypeExpr): string {
  if (type.kind === "array") return "an array; to make a string from it use .join(sep)";
  if (type.kind === "record") return "a record";
  return type.kind === "scalar" ? `a ${type.type}` : "not a string";
}

/**
 * The type a `.lines()` / `.split(sep)` hop yields from `cur` (the type reached
 * so far, named `curName`): a definite `[string]` for a `string` or string enum,
 * with the hop's display `label`. A non-string receiver, or a literal empty
 * separator, is an error message.
 */
export function splitHopType(
  cur: TypeExpr,
  hop: Extract<PathHop, { kind: "lines" | "split" }>,
  curName: string,
): { ok: true; type: TypeExpr; label: string } | { ok: false; message: string } {
  const isString = (cur.kind === "scalar" && cur.type === "string") || cur.kind === "enum";
  if (!isString) {
    const method = hop.kind === "lines" ? ".lines()" : ".split(sep)";
    return { ok: false, message: `${method} needs a string; "${curName}" is ${typeDescription(cur)}` };
  }
  if (hop.kind === "split" && !hop.sepIsName && hop.sep === "") {
    return { ok: false, message: `.split needs a non-empty separator; "" splits nothing` };
  }
  return { ok: true, type: STRING_LIST, label: hop.kind === "lines" ? ".lines()" : ".split(...)" };
}

/**
 * The static root type of a path whose base is not a record / typed binding: a
 * plain (string) binding read through `.lines()` / `.split(sep)` is a `string`.
 * Any other untyped root has no static type (`undefined`).
 */
export function plainRoot(hops: PathHop[]): TypeExpr | undefined {
  return splitsBaseText(hops) ? STRING : undefined;
}

/**
 * The static root type of path `base`: its record / typed binding in
 * `recordTypes`, else `string` when the first hop is `.lines()` / `.split(sep)`
 * (a plain string binding read as text). `undefined` for a plain (string) name
 * with no hops. `{ error }` for any other hop on an untyped base, and for a
 * `.lines()` / `.split` base naming no binding in scope (checked only when the
 * caller passes `knownVars`).
 */
export function pathRoot(
  base: string,
  hops: PathHop[],
  ctx: { recordTypes: Map<string, TypeExpr>; knownVars?: Set<string>; recoverBindings?: Set<string> },
): TypeExpr | { error: string } | undefined {
  const rec = ctx.recordTypes.get(base);
  if (rec !== undefined || hops.length === 0) return rec;
  if (!splitsBaseText(hops)) {
    return { error: `"${base}" is not a typed prompt capture; dot notation requires a prompt with "returns" schema` };
  }
  if (ctx.knownVars && !ctx.knownVars.has(base) && !ctx.recoverBindings?.has(base)) {
    return { error: `unknown identifier "${base}"; declare it with "const", use a capture, or add a def parameter` };
  }
  return STRING;
}
