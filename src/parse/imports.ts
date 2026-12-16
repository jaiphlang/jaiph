import type { ImportDef, ScriptImportDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import type { Token } from "./lexer";
import { fail, SINGLE_QUOTE_MESSAGE, stripQuotes } from "./core";
import { adjacent, tokenizeLine, type BodyCursor } from "./body-cursor";
import { parseUseClauseKeys } from "./scripts";
import { parseReturnsTokens } from "./returns-clause";
import { typeTokensFrom } from "./type-expr";

/** True when `tok` is the identifier `text`. */
function isWord(tok: Token | undefined, text: string): boolean {
  return tok?.kind === "ident" && tok.text === text;
}

/**
 * `<path> as <alias>` in `toks[from..end)`, after the keyword token
 * `toks[from - 1]`. The alias is the last token and `as` the one before it,
 * each set off by whitespace; the path is the line text between the keyword
 * and `as`, written as anything (a `"…"` string in practice).
 */
function parsePathAlias(
  filePath: string,
  raw: string,
  lineNo: number,
  toks: Token[],
  from: number,
  end: number,
  expected: string,
): { path: string; alias: string; loc: { line: number; col: number } } {
  const kw = toks[from - 1]!;
  const alias = toks[end - 1];
  const as = toks[end - 2];
  const pathStart = kw.col - 1 + kw.text.length;
  const between = as ? raw.slice(pathStart, as.col - 1) : "";
  if (
    end - 2 < from ||
    alias?.kind !== "ident" ||
    !isWord(as, "as") ||
    adjacent(as!, alias) ||
    between.length < 3 ||
    !/^\s[^]*\s$/.test(between)
  ) {
    fail(filePath, expected, lineNo);
  }
  const pathRaw = between.trim();
  if (pathRaw.startsWith("'")) {
    fail(filePath, SINGLE_QUOTE_MESSAGE, lineNo);
  }
  const path = stripQuotes(pathRaw);
  if (path === "") {
    const pathCol = pathStart + (between.length - between.trimStart().length) + 1;
    fail(filePath, "import path must not be empty", lineNo, pathCol);
  }
  return {
    path,
    alias: alias.text,
    loc: { line: lineNo, col: toks[0]!.col },
  };
}

/** `import "<path>" as <alias>` on line `raw`. */
export function parseImportLine(
  filePath: string,
  raw: string,
  lineNo: number,
  toks: Token[] = tokenizeLine(filePath, raw, lineNo),
): ImportDef {
  return parsePathAlias(filePath, raw, lineNo, toks, 1, toks.length, 'import must match: import "<path>" as <alias>');
}

/**
 * The `use` token of a trailing `as <alias> use KEY …` clause: the last
 * `as <ident> use <more>` run, each part set off by whitespace.
 */
function useClauseIndex(toks: Token[]): number {
  for (let u = toks.length - 2; u >= 3; u -= 1) {
    const [as, alias, use, next] = [toks[u - 2]!, toks[u - 1]!, toks[u]!, toks[u + 1]!];
    if (
      isWord(use, "use") &&
      alias.kind === "ident" &&
      isWord(as, "as") &&
      !adjacent(toks[u - 3]!, as) &&
      !adjacent(as, alias) &&
      !adjacent(alias, use) &&
      !adjacent(use, next)
    ) {
      return u;
    }
  }
  return -1;
}

/** Index of the `returns` keyword in an `import script` line's tokens, or -1. */
function returnsIndex(toks: Token[]): number {
  return toks.findIndex((t, i) => i >= 2 && t.kind === "ident" && t.text === "returns");
}

/**
 * The `import script` declaration whose line starts at `start`. A `returns`
 * record may continue over later lines while a `{` / `[` is open, as on a
 * named script; its tokens are read through to the close. Returns the
 * declaration and the position after its last line.
 */
export function parseScriptImportAt(cursor: BodyCursor, start: number): { decl: ScriptImportDef; next: number } {
  const toks = cursor.lineTokensOf(start);
  const raw = cursor.text(start);
  const lineNo = cursor.lineNo(start);
  const retIdx = returnsIndex(toks);
  if (retIdx === -1) return { decl: parseScriptImportLine(cursor.filePath, raw, lineNo, toks), next: cursor.next(start) };
  const type = typeTokensFrom(cursor, toks[retIdx]!.offset);
  const decl = parseScriptImportLine(cursor.filePath, raw, lineNo, [...toks.slice(0, retIdx), ...type.toks]);
  return { decl, next: type.next };
}

/** `import script "<path>" as <alias> [use KEY …] [returns T]` on line `raw`. */
export function parseScriptImportLine(
  filePath: string,
  raw: string,
  lineNo: number,
  toks: Token[] = tokenizeLine(filePath, raw, lineNo),
): ScriptImportDef {
  // A trailing `returns T` (an unquoted type) comes after the optional
  // `use` clause. Strip it off the head first so the alias / `use` scan — which
  // slices `raw` by column — never sees it. `returns` is reserved, so it cannot
  // be an alias or a `use` key.
  const retIdx = returnsIndex(toks);
  let returns: TypeExpr | undefined;
  let headToks = toks;
  let headRaw = raw;
  if (retIdx !== -1) {
    const retTok = toks[retIdx]!;
    const parsed = parseReturnsTokens(filePath, toks, retIdx);
    const extra = toks[parsed.next];
    if (extra) fail(filePath, `unexpected "${extra.text.slice(0, 40)}" after the type`, extra.line, extra.col);
    returns = parsed.returns;
    headToks = toks.slice(0, retIdx);
    headRaw = raw.slice(0, retTok.col - 1);
  }

  // `use KEY [KEY ...]` after the alias requests host keys for this script's
  // spawns, same clause as on a named script declaration.
  const u = useClauseIndex(headToks);
  const def = parsePathAlias(
    filePath,
    headRaw,
    lineNo,
    headToks,
    2,
    u === -1 ? headToks.length : u,
    'import script must match: import script "<path>" as <alias> [use KEY ...] [returns T]',
  );
  if (def.alias === "use") {
    fail(filePath, `"use" is reserved and cannot be a script alias`, lineNo);
  }
  const ret = returns !== undefined ? { returns } : {};
  if (u === -1) return { ...def, ...ret };
  const useTok = headToks[u]!;
  return {
    ...def,
    use: parseUseClauseKeys(filePath, headRaw.slice(useTok.col - 1 + useTok.text.length), lineNo),
    ...ret,
  };
}
