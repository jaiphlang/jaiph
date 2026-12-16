/**
 * Shared field-path grammar and tokenizer (layer-0 leaf, no I/O).
 *
 * A field path is a base identifier followed by a sequence of hops:
 *   - `.field` — a record field access, or `.length` on an array (its length);
 *   - `[index]` — array indexing, where `index` is a non-negative integer literal
 *     or a `number`-typed name;
 *   - `.join(sep)` — join an array of scalars into a string, where `sep` is a
 *     double-quoted string literal (ordinary escapes) or a `string`-typed name;
 *   - `.lines()` / `.split(sep)` — split a string into a `[string]` (the inverse
 *     of `.join`); `sep` takes the same forms as `.join`'s.
 *
 * Paths flow through the program as verbatim strings (`r.list[0].name`,
 * `xs.length`, `m[0][1]`, `xs.join(", ")`) in coalesce sources, `${…}`
 * interpolation, bare `const` / `return` / subject / argument positions. This
 * leaf is the single place that defines what a path looks like and splits one
 * into hops, so the parser (grammar gates), the compiler (static typing), the
 * runtime (value resolution), and the config-string interpolator all agree.
 */

/** One hop of a field path. */
export type PathHop =
  | { kind: "field"; name: string }
  | { kind: "index"; raw: string } // `raw` is a digit string or an identifier name.
  | { kind: "join"; sep: string; sepIsName: boolean } // `sep` is a decoded separator, or a name when `sepIsName`.
  | { kind: "split"; sep: string; sepIsName: boolean } // Same separator forms as `join`.
  | { kind: "lines" };

/** A field path split into its base identifier and hops. */
export interface ParsedPath {
  base: string;
  hops: PathHop[];
}

/** An identifier (unanchored regex fragment). */
export const IDENT_SRC = "[A-Za-z_][A-Za-z0-9_]*";
/** A `.join(sep)` / `.split(sep)` separator: a double-quoted string literal or a bare name (unanchored). */
export const JOIN_SEP_SRC = `"(?:[^"\\\\\\n]|\\\\.)*"|${IDENT_SRC}`;
/**
 * One path hop: `.join(sep)` / `.split(sep)`, `.lines()`, `.ident`, or
 * `[digits|ident]` (unanchored regex fragment). `.lines` / `.split` / `.join`
 * without `(` stay ordinary field hops.
 */
export const PATH_HOP_SRC = `(?:\\.(?:join|split)\\((?:${JOIN_SEP_SRC})\\)|\\.lines\\(\\)|\\.${IDENT_SRC}|\\[(?:[0-9]+|${IDENT_SRC})\\])`;
/** A full field path: a base identifier then zero or more hops (unanchored). */
export const FIELD_PATH_SRC = `${IDENT_SRC}${PATH_HOP_SRC}*`;

/**
 * ` ?? default` after a path in `${…}`: a quoted string (group: its raw inner
 * text), a number / boolean literal (group: the token), or a name (group: the
 * name). Three capture groups, so the source token kind comes from the grammar.
 */
const COALESCE_DEFAULT_SRC = ` \\?\\? (?:"((?:[^"\\\\]|\\\\.)*)"|(-?[0-9]+(?:\\.[0-9]+)?|true|false)|(${IDENT_SRC}))`;
/**
 * The text a literal-default group of `COALESCE_DEFAULT_SRC` prints as: a number
 * in canonical JSON form (`1.50` → `1.5`, `3.0` → `3`), as a number bound to a
 * name prints; `true` / `false` unchanged.
 */
export function coalesceLiteralText(lit: string): string {
  return lit === "true" || lit === "false" ? lit : JSON.stringify(Number(lit));
}
/** `${path ?? default}` (unanchored). Groups: path, quoted default inner, literal default, name default. */
export const STRING_COALESCE_SRC = `\\$\\{(${FIELD_PATH_SRC})${COALESCE_DEFAULT_SRC}\\}`;
/**
 * A config-value reference: `${path}` or `${path ?? default}`, not after a `\`
 * (unanchored). Groups: path, quoted default inner, literal default, name default.
 */
export const CONFIG_REF_SRC = `(?<!\\\\)\\$\\{(${FIELD_PATH_SRC})(?:${COALESCE_DEFAULT_SRC})?\\}`;

const FIELD_PATH_RE = new RegExp(`^${FIELD_PATH_SRC}$`);
const HOP_RE = new RegExp(
  `\\.(join|split)\\((${JOIN_SEP_SRC})\\)|\\.(lines)\\(\\)|\\.(${IDENT_SRC})|\\[(${IDENT_SRC}|[0-9]+)\\]`,
  "g",
);
const LEADING_FIELD_PATH_RE = new RegExp(`^${FIELD_PATH_SRC}`);

/**
 * Decode the ordinary escapes of a `.join("…")` separator: `\n` / `\t` / `\r`
 * become their control characters, `\"` / `\\` their literal character, and any
 * other `\x` keeps the bare character. Unlike a normal Jaiph double-quoted string
 * (whose only escape is `\"`), the separator decodes `\n` to a real newline so
 * `xs.join("\n")` prints one element per line.
 */
export function decodeJoinSep(inner: string): string {
  return inner.replace(/\\(.)/g, (_m, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c));
}

/** True when `hop` is a method hop (`.join(sep)`, `.split(sep)`, `.lines()`), which carries a `(…)`. */
export function isMethodHop(hop: PathHop): boolean {
  return hop.kind === "join" || hop.kind === "split" || hop.kind === "lines";
}

/**
 * True when a path's first hop is `.lines()` / `.split(sep)`: the base is then
 * read as text (a plain string binding), not as a record.
 */
export function splitsBaseText(hops: PathHop[]): boolean {
  const first = hops[0];
  return first !== undefined && (first.kind === "lines" || first.kind === "split");
}

/**
 * The leading field path of `text` when it has a method hop (`xs.join(", ")` in
 * `xs.join(", ") ?? "-"`, `out.lines()[0]`, `s.split(",").length`), or `null`.
 * Lets a value-position parser route such a path away from the managed-call branch
 * its `(…)` would otherwise trigger, without re-tokenising.
 */
export function matchLeadingJoinPath(text: string): string | null {
  const m = LEADING_FIELD_PATH_RE.exec(text);
  if (!m) return null;
  return parseFieldPath(m[0]).hops.some(isMethodHop) ? m[0] : null;
}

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
    if (m[1] !== undefined) {
      const kind = m[1] === "join" ? "join" : "split";
      const tok = m[2]!;
      if (tok.startsWith('"')) hops.push({ kind, sep: decodeJoinSep(tok.slice(1, -1)), sepIsName: false });
      else hops.push({ kind, sep: tok, sepIsName: true });
    } else if (m[3] !== undefined) hops.push({ kind: "lines" });
    else if (m[4] !== undefined) hops.push({ kind: "field", name: m[4] });
    else hops.push({ kind: "index", raw: m[5]! });
  }
  return { base, hops };
}

/**
 * Resolve every `[index]` hop whose raw is a name, and every `.join(name)` /
 * `.split(name)` hop whose separator is a name, to that name's text value via
 * `lookup`; digit-literal indices and quoted separators pass through unchanged.
 * The result's index raws are the concrete values a runtime walker coerces to an
 * integer (an out-of-range, negative, non-integer, or unresolvable value lands as
 * absent); a `.join` / `.split` hop is left with a concrete separator string. A
 * `.split(name)` whose name holds "" throws: an empty separator has no meaning
 * (a literal `""` is rejected at compile time). A record / scalar walker never
 * has to know about scope.
 */
export function resolveIndexNames(hops: PathHop[], lookup: (name: string) => string | undefined): PathHop[] {
  return hops.map((h) => {
    if (h.kind === "join" || h.kind === "split") {
      if (!h.sepIsName) return h;
      const sep = lookup(h.sep) ?? "";
      if (h.kind === "split" && sep === "") throw new Error(`.split(${h.sep}): the separator "${h.sep}" is empty`);
      return { kind: h.kind, sep, sepIsName: false };
    }
    if (h.kind === "lines") return h;
    if (h.kind !== "index" || /^[0-9]+$/.test(h.raw)) return h;
    return { kind: "index", raw: lookup(h.raw) ?? "" };
  });
}

/** A `${path ?? "default"}` coalesce interpolation (nested quoted default), anchored at `${`. */
const COALESCE_INTERP_RE = new RegExp(
  `^\\$\\{${FIELD_PATH_SRC} \\?\\? (?:"(?:[^"\\\\\\n]|\\\\.)*"|-?[0-9]+(?:\\.[0-9]+)?|[A-Za-z_][A-Za-z0-9_]*)\\}`,
);
/** A plain `${path}` interpolation (incl. a `.join("…")` hop), anchored at `${`. */
const PATH_INTERP_RE = new RegExp(`^\\$\\{${FIELD_PATH_SRC}\\}`);

/**
 * Decode the inner text of a single-line double-quoted string: `\"` is the only
 * escape. A `${…}` interpolation is skipped whole, so a quoted `?? "d\"q"` default
 * or `.join("\"")` separator inside it keeps its own escape for the interpolation
 * to decode. Inverse of `encodeQuoted` in `parse/core.ts`.
 */
export function decodeQuotedInner(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i += 1) {
    const skip = inner[i] === "$" && inner[i + 1] === "{" && inner[i - 1] !== "\\" ? interpolationSkipLength(inner, i, inner.length) : 0;
    if (skip > 0) {
      out += inner.slice(i, i + skip);
      i += skip - 1;
    } else if (inner[i] === "\\" && inner[i + 1] === '"') {
      out += '"';
      i += 1;
    } else {
      out += inner[i];
    }
  }
  return out;
}

/**
 * Length of the `${…}` interpolation opening at `start` (`$`, `{` at `start+1`)
 * inside a double-quoted string — a `${path}` / `${path.join("…")}`, a
 * `${path ?? "default"}` coalesce, or a `${[ … ].join(";")}` comprehension — or 0
 * when it is not one of those. Lets a double-quote scanner skip a `${…}` whose
 * nested `"` / `}` would otherwise close the outer string. Shared by the lexer and
 * the `const` / record-literal string readers so they agree on where a string ends.
 */
export function interpolationSkipLength(content: string, start: number, limit: number): number {
  const slice = content.slice(start, limit);
  const m = COALESCE_INTERP_RE.exec(slice) ?? PATH_INTERP_RE.exec(slice);
  if (m) return m[0].length;
  return comprehensionInterpLength(content, start, limit);
}

/**
 * Length of a `${[ … ].join(";")}` / `${[ … ].length}` / `${[ … ]}` comprehension
 * interpolation that opens at `$` (`{` at `start+1`), including the closing `}`, or
 * 0 when `${` is not a `[`-led braced region closing on `[start, limit)`. Balances
 * `{ }` depth and skips `" … "` strings (honoring `\"`) and never crosses a newline,
 * so a quoted join separator inside does not end the scan. One definition shared by
 * the string lexer, the interpolation checker, and the string-comprehension scanner.
 */
export function comprehensionInterpLength(content: string, start: number, limit: number): number {
  let j = start + 2;
  while (j < limit && (content[j] === " " || content[j] === "\t")) j += 1;
  if (content[j] !== "[") return 0;
  let depth = 1; // the `{` of `${`
  while (j < limit && content[j] !== "\n") {
    const c = content[j];
    if (c === '"') {
      j += 1;
      while (j < limit && content[j] !== '"' && content[j] !== "\n") {
        if (content[j] === "\\") j += 1;
        j += 1;
      }
      if (content[j] !== '"') return 0;
      j += 1;
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return j + 1 - start;
    }
    j += 1;
  }
  return 0;
}
