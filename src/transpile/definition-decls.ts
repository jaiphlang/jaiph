// Declarations of one `.jh` source, read from its tokens, for go-to-declaration
// (`definition.ts`). Each declaration carries its name token and the source
// range it is visible in. A reference resolves to the innermost declaration
// whose range holds it; shadowing is E_VALIDATE, so in a valid module only one
// declaration of a name is ever visible at a spot.

import { tokenize, type Token } from "../parser";

export type DeclKind = "def" | "script" | "prompt" | "const" | "type" | "import" | "import_script" | "param";

export interface Decl {
  name: string;
  kind: DeclKind;
  /** The declaration's name token (the jump target). */
  tok: Token;
  exported: boolean;
  /** Visible range `[start, end)` as source offsets. */
  start: number;
  end: number;
  /** The path string of an `import` / `import script`. */
  pathTok?: Token;
}

export interface SourceIndex {
  /** Every token except comments (newlines kept: they end statements). */
  sig: Token[];
  /** For an opener (`{`, `${`, `(`, `[`), the index of its closer (or the last token). */
  match: number[];
  /** Index of the innermost `{` / `${` around each token, or -1 at module level. */
  encl: number[];
  decls: Decl[];
}

const DECL_KEYWORDS = new Set(["def", "script", "prompt", "const", "type"]);
const OPENERS = new Set(["{", "${", "(", "["]);
const CLOSERS = new Set(["}", ")", "]"]);

const isPunct = (t: Token | undefined, text: string): boolean => t?.kind === "punct" && t.text === text;
const isIdent = (t: Token | undefined, text: string): boolean => t?.kind === "ident" && t.text === text;
const isOpener = (t: Token | undefined): boolean => t?.kind === "punct" && OPENERS.has(t.text);
const isCloser = (t: Token | undefined): boolean => t?.kind === "punct" && CLOSERS.has(t.text);
export const tokEnd = (t: Token): number => t.offset + t.text.length;

/** Tokenize `source` and collect its declarations; null when it does not lex (mid-edit). */
export function indexSource(source: string, file: string): SourceIndex | null {
  let tokens: Token[];
  try {
    tokens = tokenize(source, file);
  } catch {
    return null;
  }
  const sig = tokens.filter((t) => t.kind !== "comment");
  const match: number[] = [];
  const encl: number[] = [];
  const stack: number[] = [];
  for (let i = 0; i < sig.length; i += 1) {
    const braces = stack.filter((s) => sig[s]!.text !== "(" && sig[s]!.text !== "[");
    encl[i] = braces.length > 0 ? braces[braces.length - 1]! : -1;
    if (isOpener(sig[i])) stack.push(i);
    if (isCloser(sig[i]) && stack.length > 0) match[stack.pop()!] = i;
  }
  for (const open of stack) match[open] = sig.length - 1;
  const index: SourceIndex = { sig, match, encl, decls: [] };
  for (let i = 0; i < sig.length; i += 1) collectAt(index, i, source.length);
  return index;
}

/** The token before `i` ends a statement (or there is none). */
function statementStart(sig: Token[], i: number): boolean {
  const p = sig[i - 1];
  return !p || p.kind === "newline" || isPunct(p, "{") || isPunct(p, "}") || isPunct(p, ";");
}

/** Index of the token that ends the statement starting at `i` (a newline or the enclosing closer). */
function statementEnd(sig: Token[], i: number): number {
  let depth = 0;
  for (let k = i; k < sig.length; k += 1) {
    const t = sig[k]!;
    if (isOpener(t)) depth += 1;
    if (isCloser(t)) {
      if (depth === 0) return k;
      depth -= 1;
    }
    if (t.kind === "newline" && depth === 0 && !isPunct(sig[k - 1], "\\")) return k;
  }
  return sig.length;
}

function offsetAt(sig: Token[], k: number, sourceLength: number): number {
  return k < sig.length ? sig[k]!.offset : sourceLength;
}

/** Range of the block around token `i`: the module, or the innermost `{ … }`. */
function scopeOf(index: SourceIndex, i: number): { start: number; end: number } {
  const open = index.encl[i]!;
  if (open === -1) return { start: 0, end: Infinity };
  return { start: index.sig[open]!.offset, end: tokEnd(index.sig[index.match[open]!]!) };
}

function collectAt(index: SourceIndex, i: number, sourceLength: number): void {
  const { sig, decls } = index;
  const t = sig[i]!;
  if (t.kind !== "ident") return;
  if (t.text === "import" && statementStart(sig, i)) {
    const script = isIdent(sig[i + 1], "script");
    const at = script ? i + 2 : i + 1;
    const pathTok = sig[at];
    const alias = sig[at + 2];
    if (pathTok?.kind === "string" && isIdent(sig[at + 1], "as") && alias?.kind === "ident") {
      const kind = script ? "import_script" : "import";
      decls.push({ name: alias.text, kind, tok: alias, exported: false, start: 0, end: Infinity, pathTok });
    }
    return;
  }
  if (!DECL_KEYWORDS.has(t.text)) return;
  const exported = isIdent(sig[i - 1], "export") && statementStart(sig, i - 1);
  if (!exported && !statementStart(sig, i)) return;
  const name = sig[i + 1];
  if (name?.kind !== "ident") return;
  const end = statementEnd(sig, i);
  if (t.text === "type" && !isPunct(sig[i + 2], "=")) return;
  // `prompt p(x) … = body` declares; a statement `prompt p(x)` is a call.
  if (t.text === "prompt" && !hasTopLevelEquals(sig, i + 2, end)) return;
  decls.push({ name: name.text, kind: t.text as DeclKind, tok: name, exported, ...scopeOf(index, i) });
  const paren = i + 2;
  if ((t.text === "def" || t.text === "prompt") && isPunct(sig[paren], "(")) {
    const scope = { start: sig[paren]!.offset, end: offsetAt(sig, end, sourceLength) };
    let depth = 0;
    for (let k = paren; k <= index.match[paren]!; k += 1) {
      if (isOpener(sig[k])) depth += 1;
      if (isCloser(sig[k])) depth -= 1;
      const p = sig[k]!;
      const prev = sig[k - 1];
      if (depth === 1 && p.kind === "ident" && (isPunct(prev, "(") || isPunct(prev, ","))) {
        decls.push({ name: p.text, kind: "param", tok: p, exported: false, ...scope });
      }
    }
  }
}

function hasTopLevelEquals(sig: Token[], from: number, end: number): boolean {
  let depth = 0;
  for (let k = from; k < end; k += 1) {
    if (isOpener(sig[k])) depth += 1;
    if (isCloser(sig[k])) depth -= 1;
    if (depth === 0 && isPunct(sig[k], "=")) return true;
  }
  return false;
}

/** The innermost declaration of `name` visible at source offset `at`. */
export function visibleDecl(index: SourceIndex, name: string, at: number): Decl | undefined {
  let best: Decl | undefined;
  for (const d of index.decls) {
    if (d.name !== name || at < d.start || at >= d.end) continue;
    if (!best || d.end - d.start < best.end - best.start) best = d;
  }
  return best;
}
