import type { EnvEntry, EnvRef } from "../types";
import { ENV_KEY_RE, isReservedEnvKey } from "../env-reserved";
import { fail } from "./core";
import { lex, type Token } from "./lexer";
import { isPunct, type BodyCursor } from "./body-cursor";

// The child-environment clause on a script, `import script`, or named prompt:
// the flat `use KEY …` list, or its block spelling `env { KEY, NAME: value }`.
// The block may continue over later lines while its `{` is open (as a
// `returns` record does); the declaration's `=` / body / `returns` then
// follows the closing `}` on that line.

const ENV_BLOCK_MESSAGE = "host keys go in an env block: env { KEY }";
const ENV_REF_MESSAGE =
  "env bindings interpolate only ${host.KEY} and a const path ${name} / ${name.field}";
const HOST_MESSAGE = "host reads one grant key: host.KEY";
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `key` as an `env { }` key / child name / `host.KEY`: a valid env var name that is not reserved. */
function checkEnvKey(filePath: string, key: string, what: string, line: number, col: number): void {
  if (!ENV_KEY_RE.test(key)) {
    fail(filePath, `E_ENV_INVALID ${what} "${key}" is not a valid environment variable name (must match [A-Za-z_][A-Za-z0-9_]*)`, line, col);
  }
  if (isReservedEnvKey(key)) {
    fail(filePath, `E_ENV_RESERVED env cannot name reserved key "${key}" (same rule as --env); runtime-managed keys are off-limits`, line, col);
  }
}

/** A dotted path's names as a ref: `host.KEY` is a grant read, anything else a const path. */
function pathRef(filePath: string, names: string[], line: number, col: number): EnvRef {
  const [base] = names;
  if (base === "env") fail(filePath, `env.KEY is not a value; read a grant with host.KEY`, line, col);
  if (base === "host") {
    if (names.length !== 2) fail(filePath, HOST_MESSAGE, line, col);
    checkEnvKey(filePath, names[1]!, "host key", line, col);
    return { host: names[1]! };
  }
  return { path: names };
}

/**
 * The parts of a binding string's inner text: literal text and `${…}` refs.
 * `\"` is a quote and `\${` a literal `${`; every other `${…}` must be
 * `${host.KEY}` or a const path.
 */
function templateParts(filePath: string, inner: string, line: number, col: number): Array<string | EnvRef> {
  const parts: Array<string | EnvRef> = [];
  let text = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === "\\" && (inner[i + 1] === '"' || (inner[i + 1] === "$" && inner[i + 2] === "{"))) {
      text += inner[i + 1];
      i += 1;
      continue;
    }
    if (ch !== "$" || inner[i + 1] !== "{") {
      text += ch;
      continue;
    }
    const close = inner.indexOf("}", i + 2);
    const body = close === -1 ? "" : inner.slice(i + 2, close);
    const names = body.split(".");
    if (close === -1 || !names.every((n) => IDENT_RE.test(n))) fail(filePath, ENV_REF_MESSAGE, line, col);
    if (text) parts.push(text);
    text = "";
    parts.push(pathRef(filePath, names, line, col));
    i = close;
  }
  if (text) parts.push(text);
  return parts;
}

/**
 * The value after `NAME:` starting at `toks[i]`: a double-quoted string or a
 * dotted path. Returns the value and the index of the token after it.
 */
function parseValue(filePath: string, toks: Token[], i: number): { value: NonNullable<EnvEntry["value"]>; next: number } {
  const first = toks[i];
  if (first?.kind === "string") {
    return { value: { parts: templateParts(filePath, first.text.slice(1, -1), first.line, first.col), raw: first.text }, next: i + 1 };
  }
  if (first?.kind !== "ident") {
    fail(filePath, 'env binding value must be a "string" or a path (host.KEY, name, name.field)', first?.line ?? 1, first?.col ?? 1);
  }
  const names = [first.text];
  let j = i + 1;
  while (isPunct(toks[j], ".") && toks[j + 1]?.kind === "ident") {
    names.push(toks[j + 1]!.text);
    j += 2;
  }
  return { value: { ref: pathRef(filePath, names, first.line, first.col) }, next: j };
}

/**
 * The `env { … }` block whose `{` sits at source offset `brace`. Entries are
 * separated by `,` or newlines; a `#` comment line inside is skipped. Returns
 * the entries and `end`, the source offset just past the closing `}`.
 */
export function parseEnvBlockAt(cursor: BodyCursor, brace: number): { entries: EnvEntry[]; end: number } {
  const filePath = cursor.filePath;
  const lineAt = cursor.lineStartAt(brace);
  const toks: Token[] = [];
  for (const tok of lex(cursor.source, filePath, {
    start: brace,
    startAt: { line: cursor.lineNo(lineAt), col: brace - lineAt + 1 },
    scripts: false,
  })) {
    if (tok.kind === "comment") continue;
    toks.push(tok);
    if (isPunct(tok, "}")) break;
  }
  const open = toks[0]!;
  const entries: EnvEntry[] = [];
  const seen = new Set<string>();
  let i = 1;
  for (;;) {
    while (toks[i]?.kind === "newline") i += 1;
    const tok = toks[i];
    if (!tok) fail(filePath, "env block is missing its closing }", open.line, open.col);
    if (isPunct(tok, "}")) break;
    if (tok.kind !== "ident") fail(filePath, `unexpected "${tok.text.slice(0, 40)}" in env block; expected KEY or NAME: value`, tok.line, tok.col);
    checkEnvKey(filePath, tok.text, "env key", tok.line, tok.col);
    if (seen.has(tok.text)) fail(filePath, `duplicate env name "${tok.text}"`, tok.line, tok.col);
    seen.add(tok.text);
    const loc = { line: tok.line, col: tok.col };
    if (isPunct(toks[i + 1], ":")) {
      const { value, next } = parseValue(filePath, toks, i + 2);
      entries.push({ name: tok.text, value, loc });
      i = next;
    } else {
      entries.push({ name: tok.text, loc });
      i += 1;
    }
    const sep = toks[i];
    if (isPunct(sep, ",")) i += 1;
    else if (sep?.kind !== "newline" && !isPunct(sep, "}")) {
      fail(filePath, `unexpected "${sep?.text.slice(0, 40) ?? ""}" in env block; separate entries with , or a newline`, sep?.line ?? tok.line, sep?.col ?? tok.col);
    }
  }
  if (entries.length === 0) fail(filePath, ENV_BLOCK_MESSAGE, open.line, open.col);
  const close = toks[i]!;
  return { entries, end: close.offset + 1 };
}

/**
 * Parse the `use KEY [KEY …]` list. Identifiers only — no quotes, no `${…}`,
 * no braces (`use { KEY }` is the block spelling of `env`). Same reserved-key
 * contract as `--env`: the clause requests host keys, `--env` grants them.
 */
export function parseUseClauseKeys(filePath: string, clause: string, lineNo: number): string[] {
  if (clause.trim().startsWith("{")) {
    fail(filePath, "use takes a flat list: use KEY [KEY ...]; the block form is env { KEY }", lineNo);
  }
  const keys = clause.trim().split(/\s+/).filter((k) => k.length > 0);
  if (keys.length === 0) {
    fail(filePath, "use clause requires at least one environment variable name: use KEY [KEY ...]", lineNo);
  }
  for (const key of keys) {
    if (!ENV_KEY_RE.test(key)) {
      fail(
        filePath,
        `E_ENV_INVALID use key "${key}" is not a valid environment variable name (must match [A-Za-z_][A-Za-z0-9_]*)`,
        lineNo,
      );
    }
    if (isReservedEnvKey(key)) {
      fail(
        filePath,
        `E_ENV_RESERVED use cannot request reserved key "${key}" (same rule as --env); runtime-managed keys are off-limits`,
        lineNo,
      );
    }
  }
  return keys;
}

/** A declaration's child-env clause, and where its `=` sits. */
export interface DeclClause {
  use?: string[];
  env?: EnvEntry[];
  /** Start of the line holding the `=` (the declaration line, or the line an `env` block closes on). */
  at: number;
  /** Index just past the `=` in the text of line `at`. */
  afterEq: number;
}

/**
 * The optional `use KEY …` or `env { … }` clause and the `=` after a
 * declaration's name or parameter list, read from line `at` at index `from`.
 * Null when no `=` follows the name / clause.
 */
export function declClauseAndEquals(cursor: BodyCursor, at: number, from: number): DeclClause | null {
  const filePath = cursor.filePath;
  const raw = cursor.text(at);
  const envKw = /^\s+env(?![A-Za-z0-9_])\s*/.exec(raw.slice(from));
  if (envKw) {
    const braceIdx = from + envKw[0].length;
    if (raw[braceIdx] !== "{") fail(filePath, ENV_BLOCK_MESSAGE, cursor.lineNo(at), braceIdx + 1);
    const { entries, end } = parseEnvBlockAt(cursor, at + braceIdx);
    const closeAt = cursor.lineStartAt(end);
    const m = /^\s*=/.exec(cursor.text(closeAt).slice(end - closeAt));
    return m ? { env: entries, at: closeAt, afterEq: end - closeAt + m[0].length } : null;
  }
  const m = /^(?:\s+use\s+([^=]+?))?\s*=/.exec(raw.slice(from));
  if (!m) return null;
  const use = m[1] !== undefined ? parseUseClauseKeys(filePath, m[1], cursor.lineNo(at)) : undefined;
  return { ...(use ? { use } : {}), at, afterEq: from + m[0].length };
}

/** Index of the `env` keyword of an `import script … as alias env {` clause in a line's tokens, or -1. */
export function envClauseIndex(toks: Token[]): number {
  return toks.findIndex((t, i) => i >= 4 && t.kind === "ident" && t.text === "env" && isPunct(toks[i + 1], "{"));
}
