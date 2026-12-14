import { jaiphError } from "../errors";
import { RESERVED_FIELD_NAMES, reservedFieldMessage } from "../prompt-schema";
import { FIELD_PATH_SRC, IDENT_SRC, PATH_HOP_SRC, interpolationSkipLength, matchLeadingJoinPath } from "../field-path";

// Re-export the `${…}`-skip helper so the string readers reach it through `core`.
export { interpolationSkipLength };

// Re-export the array-join field-path helper so the value-position parsers
// (`const` / `return` / `send` / record-literal) reach it through `./core`,
// which they already import, instead of each adding a `../field-path` dependency.
export { matchLeadingJoinPath };

export function fail(filePath: string, message: string, lineNo: number, col = 1): never {
  throw jaiphError(filePath, lineNo, col, "E_PARSE", message);
}

/**
 * Report a failed inline-type parse (`parseTypeExpr`). A reserved-field-name
 * failure carries `E_VALIDATE` and is reported with that code; every other
 * grammar failure stays `E_PARSE`, exactly as `fail` has always reported them
 * (an `E_SCHEMA`-coded grammar error keeps surfacing as `E_PARSE` at these sites).
 */
export function failTypeParse(filePath: string, code: string, message: string, lineNo: number, col = 1): never {
  throw jaiphError(filePath, lineNo, col, code === "E_VALIDATE" ? "E_VALIDATE" : "E_PARSE", message);
}

/** `E_VALIDATE` if `name` is a reserved record field name (`__proto__` / `constructor`
 *  / `prototype`); a no-op otherwise. Used by the two record-literal parsers. */
export function checkReservedFieldName(filePath: string, name: string, lineNo: number, col: number): void {
  if (RESERVED_FIELD_NAMES.has(name)) {
    throw jaiphError(filePath, lineNo, col, "E_VALIDATE", reservedFieldMessage(name));
  }
}

export const SINGLE_QUOTE_MESSAGE =
  'single-quoted strings are not supported; use double quotes ("...") instead';

/**
 * Reject a `returns T` after an inline script (`'…'(args) returns T`): only a
 * named script can declare a result type. No-op when `rest` is not a `returns`
 * clause, so the caller's normal trailing-content handling still runs.
 */
export function rejectInlineScriptReturns(filePath: string, rest: string, lineNo: number, col: number): void {
  if (/^returns\b/.test(rest.trim())) {
    fail(filePath, "name the script to declare its result type: script x = '…' returns T", lineNo, col);
  }
}

/** Shape error for a malformed `const NAME = VALUE` (top-level or in a def body). */
export const CONST_DECL_SHAPE_MESSAGE = "invalid declaration — expected: const NAME = VALUE";

export function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === `"` && last === `"`) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/**
 * Decode the inner text of a single-line double-quoted string. One rule for
 * every context: `\"` is the only escape and every other backslash stays as
 * written. Multi-line text uses a `"""` block.
 */
export function decodeQuotedInner(inner: string): string {
  return inner.replace(/\\"/g, '"');
}

/**
 * The text of a stored string literal: a quoted stored form (`"…"`, from a
 * single-line string or a `"""` block) loses its outer quotes and has `\"`
 * decoded; anything else (`${x}` sugar) is returned as is. Every consumer
 * decodes with this *before* interpolation, so a variable's value is never
 * decoded or re-scanned.
 */
export function literalText(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return decodeQuotedInner(raw.slice(1, -1));
  return raw;
}

/** Inverse of `decodeQuotedInner`: wrap a value as a single-line `"…"` string. */
export function encodeQuoted(value: string): string {
  // A `"` inside a `${…}` interpolation (a `?? "default"` / `.join("…")`) stays
  // bare: the lexer skips the whole interpolation, so escaping it would not parse.
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const skip = value[i] === "$" && value[i + 1] === "{" && value[i - 1] !== "\\" ? interpolationSkipLength(value, i, value.length) : 0;
    if (skip > 0) {
      out += value.slice(i, i + skip);
      i += skip - 1;
      continue;
    }
    out += value[i] === '"' ? '\\"' : value[i];
  }
  return `"${out}"`;
}

/** Escapes some contexts used to decode (config, match patterns, test DSL). */
const REMOVED_ESCAPE_RE = /\\[nt\\]/;

/**
 * Migration guard: `\n`, `\t`, and `\\` used to be decoded in config values,
 * match patterns, and test-DSL strings. They are kept verbatim now, so reject
 * them for one release instead of silently changing what an old file means.
 */
export function rejectRemovedEscapes(
  filePath: string,
  inner: string,
  context: string,
  lineNo: number,
  col?: number,
): void {
  const m = REMOVED_ESCAPE_RE.exec(inner);
  if (!m) return;
  fail(
    filePath,
    `${context} strings no longer decode ${m[0]}; \\" is the only escape. ` +
      `Write the character itself (a single \\ for a backslash), or use a """ block for multi-line text`,
    lineNo,
    col,
  );
}

export function isRef(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(value);
}

/**
 * Reject non-empty trailing content after a call expression (e.g. shell
 * redirection). A `||` / `&&` tail is the common "chain on failure" mistake and
 * gets a message that points at `catch`. `col` locates the offending tail (the
 * caller computes it; it stays at column 1 only when that is where it is).
 */
export function rejectTrailingContent(
  filePath: string,
  lineNo: number,
  keyword: string,
  rest: string,
  col = 1,
): void {
  const trimmed = rest.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("||") || trimmed.startsWith("&&")) {
    const op = trimmed.slice(0, 2);
    fail(filePath, `"${op}" is not supported; handle failure with: call() catch (err) { … }`, lineNo, col);
  }
  // `keyword` is already "call" for a bare call, so don't stutter "call call".
  const subject = keyword === "call" ? "call" : `${keyword} call`;
  fail(filePath, `unexpected content after ${subject}: '${trimmed}'; shell redirection (>, |, &) is not supported — use a script block`, lineNo, col);
}

/**
 * When `arg` begins with a lone single-quoted string and no `(` follows its
 * closing quote, it is a wrong-quote mistake (not an anonymous inline script);
 * reject it pointing at double quotes. Returns silently for `'body'(args)` and
 * for an unterminated `'…` (handled elsewhere).
 */
export function rejectSingleQuotedString(filePath: string, arg: string, lineNo: number, col: number): void {
  if (!arg.startsWith("'")) return;
  const close = arg.indexOf("'", 1);
  if (close === -1) return;
  if (arg.slice(close + 1).trimStart().startsWith("(")) return;
  fail(filePath, `strings use double quotes: "${arg.slice(1, close)}"`, lineNo, col);
}

/** Jaiph keywords that cannot be used as bare identifier arguments. */
const JAIPH_KEYWORDS = new Set([
  "prompt", "return", "fail", "log", "logerr", "logwarn",
  "if", "else", "not", "const", "match", "import", "export",
  "def", "script", "channel", "config", "catch", "async", "stdin",
  "returns", "send", "true", "false", "for", "in", "use", "module",
]);

/**
 * The five fields of the builtin `module` record. Shared by the compiler
 * (`validateDotFieldRef`) and the runtime (`resolveModuleField`) so "what the
 * validator accepts" and "what the runtime resolves" stay in lockstep.
 */
export const MODULE_FIELDS: readonly string[] = ["file", "dir", "name", "version", "description"];

/**
 * Names of builtin records (currently just `module`). A builtin record is a
 * value the compiler knows the fields of; its name is reserved and cannot be
 * bound by any declaration (param, const, def, script, prompt, channel, import
 * alias), at the top level or nested. Parameter names are rejected separately
 * via `JAIPH_KEYWORDS` in `parseParamList`.
 */
export function isReservedBuiltinName(name: string): boolean {
  return name === "module";
}

/** Check if a token is a bare identifier (valid identifier, not a keyword). */
export function isBareIdentifier(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(token) && !JAIPH_KEYWORDS.has(token);
}

/**
 * Bare field-path sugar with at least one hop: deep record field access
 * (`r.a.b`), array indexing (`xs[0]`, `m[0][1]`), and length (`xs.length`), to any
 * depth. Same shape as return / if / match subjects — not a module-qualified call
 * ref. A bare single identifier is {@link isBareIdentifier}, not this.
 */
const DOTTED_OR_INDEXED_RE = new RegExp(`^${IDENT_SRC}${PATH_HOP_SRC}+$`);
export function isBareDottedIdentifier(token: string): boolean {
  return DOTTED_OR_INDEXED_RE.test(token);
}

/** True when a token is a bare Jaiph interpolation ref: `${name}`, `${r.a.b}`, `${xs[0]}`, `${xs.length}`. */
const INTERP_REF_RE = new RegExp(`^\\$\\{${FIELD_PATH_SRC}\\}$`);
export function isJaiphInterpolationRef(token: string): boolean {
  return INTERP_REF_RE.test(token);
}

/**
 * Parse an unquoted `log` / `logerr` / `logwarn` RHS (the caller reads a
 * quoted string from its token): a single bare identifier, or a bare
 * `${name}` / `${name.field}` interpolation ref (stored as-is).
 */
export function parseLogMessageRhs(
  filePath: string,
  lineNo: number,
  keywordCol: number,
  logArg: string,
  keyword: "log" | "logerr" | "logwarn",
): string {
  const trimmed = logArg.trim();
  if (isBareIdentifier(trimmed) && trimmed === logArg.trim()) {
    return `\${${trimmed}}`;
  }
  if (isJaiphInterpolationRef(trimmed)) {
    return trimmed;
  }
  fail(
    filePath,
    `${keyword} must match: ${keyword} "<message>" or ${keyword} <identifier>`,
    lineNo,
    keywordCol,
  );
}

/** Split `content` on top-level commas, ignoring commas inside `{}` / `[]` / `"…"`. */
function splitTopLevelCommas(content: string): { text: string; offset: number }[] {
  const parts: { text: string; offset: number }[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]!;
    if (inStr) {
      if (ch === '"' && content[i - 1] !== "\\") inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push({ text: content.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  parts.push({ text: content.slice(start), offset: start });
  return parts;
}

/**
 * Index of the first top-level `=` outside a double-quoted string and outside any
 * `{}` / `[]` group (the separator before a parameter default `name: T = value`),
 * or -1. A `=` inside a record / array default is skipped.
 */
function topLevelEquals(s: string): number {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]!;
    if (inStr) {
      if (ch === '"' && s[i - 1] !== "\\") inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth -= 1;
    else if (ch === "=" && depth === 0) return i;
  }
  return -1;
}

/** Index of the first top-level `:` in `s` (not inside `{}` / `[]` / `"…"`), or -1. */
function topLevelColon(s: string): number {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]!;
    if (inStr) {
      if (ch === '"' && s[i - 1] !== "\\") inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth -= 1;
    else if (ch === ":" && depth === 0) return i;
  }
  return -1;
}

/**
 * Parse a parenthesised parameter list from a definition header.
 * Input: the content between '(' and ')' (exclusive).
 * Returns validated, deduplicated parameter names. When `onType` is provided
 * (def headers, typed-records 7/11), a `name: type_expr` annotation calls it with
 * the type text; without it (mock defs) a type annotation is rejected. When
 * `onDefault` is provided, a `name: T = value` default (parameter defaults) calls
 * it with the type text, the default text, and the default's start column;
 * without it a default is rejected.
 */
export function parseParamList(
  filePath: string,
  content: string,
  lineNo: number,
  baseCol = 1,
  onType?: (name: string, typeText: string, lineNo: number, col: number) => void,
  onDefault?: (
    name: string,
    typeText: string | undefined,
    defaultText: string,
    lineNo: number,
    col: number,
    defaultCol: number,
  ) => void,
  opts: { lenientNames?: boolean } = {},
): string[] {
  if (!content.trim()) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  // An optional parameter (its type ends in `?`) must come after every required
  // one; once one is seen, a later required parameter is a `E_PARSE` (rule 2).
  let sawOptional = false;
  for (const { text: raw, offset } of splitTopLevelCommas(content)) {
    // 1-based column of the parameter's first non-space character on the line.
    const col = baseCol + offset + (raw.length - raw.trimStart().length);
    // Split off a declaration-site default (`name: T = value`, parameter defaults)
    // at the first top-level `=`; the declaration part is then split on its colon.
    const eqIdx = topLevelEquals(raw);
    const declPart = eqIdx === -1 ? raw : raw.slice(0, eqIdx);
    const colonAt = topLevelColon(declPart);
    const name = (colonAt === -1 ? declPart : declPart.slice(0, colonAt)).trim();
    const typeText = colonAt === -1 ? undefined : declPart.slice(colonAt + 1).trim();
    if (!name && typeText === undefined && eqIdx === -1) {
      fail(filePath, "empty parameter name in parameter list", lineNo);
    }
    // Optionality is written on the type (`name: string?`), never on the name
    // (`name?` or `name?: T`): there is no untyped optional form (rule 1).
    if (name.endsWith("?")) {
      fail(filePath, "optional is written on the type: name: string?", lineNo, col);
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      fail(filePath, `invalid parameter name "${name}"; must be an identifier`, lineNo);
    }
    // Named-prompt parameters are free text substitution names (`lenientNames`): they
    // may shadow a keyword (`log`) and are not deduplicated, as before. `def` / mock
    // parameters keep the reserved-keyword and duplicate checks.
    if (!opts.lenientNames) {
      if (JAIPH_KEYWORDS.has(name)) {
        fail(filePath, `parameter name "${name}" is a reserved keyword`, lineNo);
      }
      if (seen.has(name)) {
        fail(filePath, `duplicate parameter name "${name}"`, lineNo);
      }
      seen.add(name);
    }
    names.push(name);
    if (eqIdx !== -1) {
      // `name: T = value` — a defaulted parameter is an optional call slot, so it
      // joins the trailing optional group. Without `onDefault` (mock defs) a
      // default is rejected, as before.
      if (onDefault === undefined) {
        fail(
          filePath,
          "default values are not supported; make the parameter optional (name: T?) and write ?? at the use site",
          lineNo,
          col,
        );
      }
      const defaultText = raw.slice(eqIdx + 1);
      const defaultCol = baseCol + offset + eqIdx + 1;
      onDefault(name, typeText, defaultText, lineNo, col, defaultCol);
      sawOptional = true;
      continue;
    }
    if (typeText !== undefined && onType === undefined) {
      fail(filePath, "parameters are bare names; default values and types are not supported", lineNo, col);
    }
    // A parameter is optional when its type carries a trailing `?`; an untyped
    // parameter is a required string.
    const isOptional = typeText !== undefined && /\?\s*$/.test(typeText);
    if (isOptional) {
      sawOptional = true;
    } else if (sawOptional) {
      fail(filePath, "optional parameters must come after required ones", lineNo, col);
    }
    if (typeText !== undefined) {
      if (typeText === "") {
        fail(filePath, `parameter "${name}" has an empty type after ':'`, lineNo, col);
      }
      onType!(name, typeText, lineNo, col);
    }
  }
  return names;
}

const CHANNEL_REF = /^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/;

function scanUnquoted(line: string, onHit: (i: number) => boolean): void {
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\\" && (inDoubleQuote || inSingleQuote)) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (!inSingleQuote && !inDoubleQuote && onHit(i)) return;
  }
}

/**
 * Match `send <payload> -> channel` when `->` appears outside quoted strings.
 */
export function matchSendOperator(line: string): { rhsText: string; channel: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("send ")) return null;
  const rest = trimmed.slice("send ".length);
  let found: { rhsText: string; channel: string } | null = null;
  scanUnquoted(rest, (i) => {
    if (rest[i] !== "-" || rest[i + 1] !== ">") return false;
    const before = rest.slice(0, i).trimEnd();
    const after = rest.slice(i + 2).trimStart();
    const channelMatch = after.match(CHANNEL_REF);
    if (channelMatch && before.length > 0) {
      found = { rhsText: before, channel: channelMatch[1] };
      return true;
    }
    return false;
  });
  return found;
}

/** True when `channel <- payload` (removed send form) appears outside quotes. */
export function matchLegacySendOperator(line: string): boolean {
  let matched = false;
  scanUnquoted(line, (i) => {
    if (line[i] !== "<" || line[i + 1] !== "-") return false;
    const before = line.slice(0, i).trimEnd();
    if (/[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(before)) {
      matched = true;
      return true;
    }
    return false;
  });
  return matched;
}

/** Parse `-> channel` after a triple-quoted send payload. */
export function parseSendChannelArrow(text: string): string | null {
  const m = text.trim().match(/^->\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/);
  return m ? m[1] : null;
}
