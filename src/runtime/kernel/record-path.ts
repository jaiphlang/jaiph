// Runtime resolution of a field path against a stored record / array value:
// deep field access (`r.a.b`), array indexing (`xs[0]`, `m[0][1]`), and length
// (`xs.length`). Split out of `schema.ts` so that file stays under the
// agent-analyzability line cap. The value model and `canonicalText` live in
// `schema.ts`; this module only walks already-parsed values (no JSON re-parse).

import { FIELD_PATH_SRC, STRING_COALESCE_SRC, coalesceLiteralText, parseFieldPath, resolveIndexNames, splitsBaseText, type PathHop } from "../../field-path";
import { classifyLiteralField } from "../../literal-field";
import { bindValue, canonicalText, type EntryBindScope, type RecordValue, type ScalarValue } from "./schema";

// Re-export the field-path grammar primitives the kernel interpreter also needs
// (path split, index-name resolution, the `${…}` path regex), so the interpreter
// reaches them through this one record-path module instead of a second import.
export { FIELD_PATH_SRC, STRING_COALESCE_SRC, coalesceLiteralText, parseFieldPath, resolveIndexNames, splitsBaseText };

/**
 * Walk `hops` into a record / array value; `undefined` means absent (a missing
 * optional field, or an out-of-range / negative / non-integer `[index]`). An
 * `[index]` hop's `raw` is the already-resolved index text (digits, or a name's
 * value substituted by the caller); `.length` on an array yields its element count
 * (a `number`). On a record, `.length` is an ordinary field access. A `.join(sep)`
 * hop (separator already resolved to a concrete string by the caller) joins an array
 * of scalars into a string, each element rendered as its canonical text; a
 * `.lines()` / `.split(sep)` hop splits a string into a string array (the text is
 * split as is, never parsed as JSON).
 */
function walkRecord(value: RecordValue, hops: PathHop[]): RecordValue | undefined {
  let cur: RecordValue = value;
  for (const hop of hops) {
    if (hop.kind === "index") {
      if (!Array.isArray(cur)) return undefined;
      const i = Number(hop.raw);
      if (!Number.isInteger(i) || i < 0 || i >= cur.length) return undefined;
      cur = cur[i]!;
      continue;
    }
    if (hop.kind === "join") {
      if (!Array.isArray(cur)) return undefined;
      cur = cur.map((e) => canonicalText(e)).join(hop.sep);
      continue;
    }
    if (hop.kind === "lines" || hop.kind === "split") {
      if (typeof cur !== "string") return undefined;
      if (hop.kind === "lines") cur = splitLines(cur);
      else if (hop.sep === "") throw new Error(".split needs a non-empty separator");
      else cur = cur.split(hop.sep);
      continue;
    }
    if (hop.name === "length" && Array.isArray(cur)) {
      cur = cur.length;
      continue;
    }
    if (cur !== null && typeof cur === "object" && !Array.isArray(cur) && Object.prototype.hasOwnProperty.call(cur, hop.name)) {
      cur = (cur as { [key: string]: RecordValue })[hop.name];
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * Split text into lines: on `\n`, a `\r\n` ending counting as one; a lone `\r`
 * (not followed by `\n`, even at the very end) is not a line ending and is kept;
 * one trailing newline adds no empty last element; `""` is `[]`; interior empty
 * lines stay.
 */
export function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** The bindings a field path is read from (a runtime scope, or a module's consts as `records`). */
export interface PathScope {
  records?: Map<string, RecordValue>;
  scalars?: Map<string, ScalarValue>;
  vars?: Map<string, string>;
  env?: Record<string, string | undefined>;
}

/**
 * The value `base` names for a walk over `hops`: its record / array binding, or —
 * when the first hop is `.lines()` / `.split(sep)` — its text binding (a string
 * read as text, never parsed as JSON). `undefined` otherwise.
 */
function rootValue(scope: PathScope, base: string, hops: PathHop[]): RecordValue | undefined {
  const rec = scope.records?.get(base);
  if (rec !== undefined) return rec;
  return splitsBaseText(hops) ? (scope.vars?.get(base) ?? scope.env?.[base]) : undefined;
}

/**
 * The value at `base` + `hops`, or `undefined` when `base` is not a record binding
 * (nor a string read through `.lines()` / `.split`; the caller then falls back to
 * `vars` / `env`). An absent optional field / out-of-range index reads as
 * `undefined` here; callers that need text map it to "".
 */
export function readRecordValue(scope: PathScope, base: string, hops: PathHop[]): RecordValue | undefined {
  const rec = rootValue(scope, base, hops);
  if (rec === undefined) return undefined;
  return walkRecord(rec, hops);
}

/**
 * The canonical text of `base` + `hops`, or `undefined` when `base` is not a
 * record binding (see {@link readRecordValue}). An absent optional / out-of-range
 * read is "". The stored value is already canonical (declared key order,
 * optionals dropped), so stringifying it is canonical JSON and no read re-parses
 * the agent's original text.
 */
export function readRecordText(scope: PathScope, base: string, hops: PathHop[]): string | undefined {
  const rec = rootValue(scope, base, hops);
  if (rec === undefined) return undefined;
  const v = walkRecord(rec, hops);
  return v === undefined ? "" : canonicalText(v);
}

/**
 * A `${base…hops}` resolver bound to a scope, for `interpolate`: `${r}` /
 * `${r.a.b}` / `${xs[0]}` / `${xs.length}` / `${out.lines().length}` read the
 * stored canonical value. The caller (`interpolate`) has already resolved any
 * `[name]` index to its value. `undefined` for a non-record base so the lookup
 * falls through to `vars` / `env`.
 */
export function recordPathResolver(scope: PathScope | undefined): (base: string, hops: PathHop[]) => string | undefined {
  return (base, hops) => (scope ? readRecordText(scope, base, hops) : undefined);
}

/** The record path of a const RHS that is exactly one whole-string interpolation (`${r}`, `${r.a.b}`, `${xs[0]}`). */
const WHOLE_INTERP_RE = new RegExp(`^\\$\\{(${FIELD_PATH_SRC})\\}$`);
export function wholeInterpolationPath(decodedRaw: string): string | undefined {
  return WHOLE_INTERP_RE.exec(decodedRaw)?.[1];
}

/**
 * The typed value at `base` + `hops`: a bare name bound to a number / boolean
 * reads its typed value from `scalars`, any other path walks `records`.
 * `undefined` when `base` is neither (the caller then reads text from `vars`).
 */
export function readTypedValue(scope: PathScope, base: string, hops: PathHop[]): RecordValue | undefined {
  const scalar = hops.length === 0 ? scope.scalars?.get(base) : undefined;
  if (scalar !== undefined) return scalar;
  return readRecordValue(scope, base, hops);
}

/**
 * The typed value of an unquoted number / boolean literal (`3`, `-1`, `1.5`,
 * `true`), or `undefined` for any other source (a quoted string, a reference).
 */
export function literalScalar(raw: string): ScalarValue | undefined {
  const cls = classifyLiteralField(raw);
  return cls?.kind === "number" || cls?.kind === "boolean" ? cls.value : undefined;
}

/**
 * `const r2 = r` / `const f = r.meta` / `const m = n` / `const b = r.ok`: when a
 * const RHS is a whole-string interpolation of a path whose value is a record,
 * array, number, or boolean, bind that typed value under `name` (see
 * {@link bindValue}) and return `true`. An annotated `const n: number = 3` /
 * `= -1` binds its number literal typed (`annotatedRaw` is the RHS source, passed
 * only when the annotation names that literal's scalar type); an unannotated
 * `const n = 3` is a string. Returns `false` for a string leaf or an
 * untyped path, so the caller binds the interpolated text instead. A `[name]`
 * index is resolved against `vars`.
 */
export function bindTypedConst(scope: EntryBindScope, name: string, decodedRaw: string, annotatedRaw?: string): boolean {
  let value: RecordValue | undefined = annotatedRaw !== undefined ? literalScalar(annotatedRaw) : undefined;
  const path = wholeInterpolationPath(decodedRaw);
  if (value === undefined && path !== undefined) {
    const { base, hops } = parseFieldPath(path);
    value = readTypedValue(scope, base, resolveIndexNames(hops, (n) => scope.vars.get(n)));
  }
  if (value === undefined || value === null || typeof value === "string") return false;
  bindValue(scope, name, value);
  return true;
}
