/**
 * Shared field-path grammar and tokenizer (layer-0 leaf, no I/O).
 *
 * A field path is a base identifier followed by a sequence of hops:
 *   - `.field` — a record field access, or `.length` on an array (its length);
 *   - `[index]` — array indexing, where `index` is a non-negative integer literal
 *     or a `number`-typed name.
 *
 * Paths flow through the program as verbatim strings (`r.list[0].name`,
 * `xs.length`, `m[0][1]`) in coalesce sources, `${…}` interpolation, bare `const`
 * / `return` / subject / argument positions. This leaf is the single place that
 * defines what a path looks like and splits one into hops, so the parser (grammar
 * gates), the compiler (static typing), the runtime (value resolution), and the
 * config-string interpolator all agree.
 */

/** One hop of a field path. */
export type PathHop =
  | { kind: "field"; name: string }
  | { kind: "index"; raw: string }; // `raw` is a digit string or an identifier name.

/** A field path split into its base identifier and hops. */
export interface ParsedPath {
  base: string;
  hops: PathHop[];
}

/** An identifier (unanchored regex fragment). */
export const IDENT_SRC = "[A-Za-z_][A-Za-z0-9_]*";
/** One path hop: `.ident` or `[digits|ident]` (unanchored regex fragment). */
export const PATH_HOP_SRC = `(?:\\.${IDENT_SRC}|\\[(?:[0-9]+|${IDENT_SRC})\\])`;
/** A full field path: a base identifier then zero or more hops (unanchored). */
export const FIELD_PATH_SRC = `${IDENT_SRC}${PATH_HOP_SRC}*`;

const FIELD_PATH_RE = new RegExp(`^${FIELD_PATH_SRC}$`);
const HOP_RE = new RegExp(`\\.(${IDENT_SRC})|\\[(${IDENT_SRC}|[0-9]+)\\]`, "g");

/** True when `token` is a whole field path (`r`, `r.a.b`, `xs[0]`, `r.rows[0].cells[2]`). */
export function isFieldPath(token: string): boolean {
  return FIELD_PATH_RE.test(token);
}

/** True when a field path contains at least one `[index]` hop. */
export function hasIndexHop(path: string): boolean {
  return path.includes("[");
}

/**
 * Split a (grammar-valid) field path into its base identifier and hops. A hop is
 * `.field` or `[index]`; an `[index]` hop keeps its raw text (digits, or the name
 * to resolve at runtime). Input is assumed to have passed {@link isFieldPath}.
 */
export function parseFieldPath(path: string): ParsedPath {
  const baseMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(path);
  const base = baseMatch ? baseMatch[0] : path;
  const rest = path.slice(base.length);
  const hops: PathHop[] = [];
  HOP_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HOP_RE.exec(rest)) !== null) {
    if (m[1] !== undefined) hops.push({ kind: "field", name: m[1] });
    else hops.push({ kind: "index", raw: m[2]! });
  }
  return { base, hops };
}

/**
 * Resolve every `[index]` hop whose raw is a name to that name's text value via
 * `lookup`, leaving digit-literal indices as they are. The result's index raws
 * are the concrete values a runtime walker coerces to an integer (an out-of-range,
 * negative, non-integer, or unresolvable value lands as absent). A record / scalar
 * walker never has to know about scope.
 */
export function resolveIndexNames(hops: PathHop[], lookup: (name: string) => string | undefined): PathHop[] {
  return hops.map((h) => {
    if (h.kind !== "index" || /^[0-9]+$/.test(h.raw)) return h;
    return { kind: "index", raw: lookup(h.raw) ?? "" };
  });
}
