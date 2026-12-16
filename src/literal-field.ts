/**
 * Classify a record / array literal field value stored as an `Expr.literal`
 * (typed-records 5/11). The parser stores each scalar field value verbatim: a
 * quoted string keeps its quotes, a number / `true` / `false` its text, and a
 * bare or dotted reference its unquoted name. Quotes therefore disambiguate a
 * string value from a reference, and the validator, the type inference, and the
 * runtime all read the form the same way through this one leaf.
 *
 * Layer-0 leaf: imports only the sibling field-path grammar leaf, no I/O.
 */

import { FIELD_PATH_SRC, decodeQuotedInner } from "./field-path";

export type LiteralField =
  /** `inner` is the text between the quotes with `\"` decoded outside `${…}`. */
  | { kind: "string"; inner: string; interpolated: boolean }
  | { kind: "number"; value: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "ref"; path: string };

const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
// A bare / dotted / indexed field path value (`r.a.b`, `xs[0]`, `xs.length`).
const REF_RE = new RegExp(`^${FIELD_PATH_SRC}$`);

/** True for an unquoted number (`3`, `-1`, `0.5`) or `true` / `false` source. */
export function isScalarLiteralSource(raw: string): boolean {
  return raw === "true" || raw === "false" || NUMBER_RE.test(raw);
}

/** Classify a scalar literal field's raw source (`"approve"`, `1`, `true`, `r.a.b`). */
export function classifyLiteralField(raw: string): LiteralField | null {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    // `\"` is the one escape, decoded before interpolation as for any quoted string (`literalText`).
    const inner = decodeQuotedInner(raw.slice(1, -1));
    return { kind: "string", inner, interpolated: /\$\{/.test(inner) };
  }
  if (raw === "true" || raw === "false") return { kind: "boolean", value: raw === "true" };
  if (NUMBER_RE.test(raw)) return { kind: "number", value: Number(raw) };
  if (REF_RE.test(raw)) return { kind: "ref", path: raw };
  return null;
}
