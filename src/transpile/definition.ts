// Go to declaration: the declaration a name at a cursor resolves to. One
// resolver for every editor (`jaiph definition`, `jaiph lsp`). Declarations
// and their visible ranges come from `definition-decls.ts`; import paths use
// the compiler's own rules (`resolve.ts`).
//
// Jumps: a call or reference to a def, script, named prompt, const, type,
// parameter, or nested declaration; `${name…}` inside a string; an import path
// or module alias (the file); an `import script` path or alias (the script
// file); `alias.name` (an exported def / script / prompt / type of the module).
// No jump: comments, script bodies, keywords, string text outside `${…}`, a
// field after `.`, a record / env key, and every env key (`use K`, `env { K }`,
// `host.K`).

import { readFileSync, statSync } from "node:fs";
import type { Token } from "../parser";
import { resolveImportPath, resolveScriptImportPath } from "./resolve";
import { indexSource, tokEnd, visibleDecl, type Decl, type SourceIndex } from "./definition-decls";

export interface DefinitionTarget {
  file: string;
  /** 1-based. */
  line: number;
  /** 1-based, in UTF-16 code units (the lexer's columns). */
  col: number;
}

interface Ctx {
  file: string;
  index: SourceIndex;
  workspaceRoot?: string;
}

const MEMBER_KINDS = new Set(["def", "script", "prompt", "type"]);
const IDENT_CHAR = /[A-Za-z0-9_]/;

/**
 * Resolve the name at 1-based `line` / `col` of `source` (the text of `file`,
 * saved or not). `workspaceRoot` enables the `.jaiph/libs` import fallback.
 */
export function findDefinition(
  file: string,
  source: string,
  line: number,
  col: number,
  workspaceRoot?: string,
): DefinitionTarget | null {
  const index = indexSource(source, file);
  if (!index) return null;
  const offset = offsetOf(source, line, col);
  if (offset < 0) return null;
  const { sig } = index;
  let i = sig.findIndex((t) => t.offset <= offset && offset < tokEnd(t));
  // A cursor just past a name (caret at the end of a word) still means that name.
  if (i < 0) i = sig.findIndex((t) => t.kind === "ident" && tokEnd(t) === offset);
  if (i < 0) return null;
  const ctx: Ctx = { file, index, workspaceRoot };
  const t = sig[i]!;
  if (t.kind === "string" || t.kind === "triple_string") return stringTarget(ctx, t, offset);
  if (t.kind !== "ident") return null;
  const own = index.decls.find((d) => d.tok === t);
  if (own) return at(file, own.tok);
  if (inUseClause(sig, i) || isKeyPosition(index, i)) return null;
  if (sig[i - 1]?.text === "." && sig[i - 1]?.kind === "punct") {
    const head = sig[i - 2];
    if (head?.kind !== "ident" || sig[i - 3]?.text === ".") return null;
    return memberTarget(ctx, head.text, head.offset, t.text);
  }
  return nameTarget(ctx, t.text, t.offset);
}

function offsetOf(source: string, line: number, col: number): number {
  let start = 0;
  for (let l = 1; l < line; l += 1) {
    const nl = source.indexOf("\n", start);
    if (nl === -1) return -1;
    start = nl + 1;
  }
  return start + col - 1;
}

function at(file: string, tok: Token): DefinitionTarget {
  return { file, line: tok.line, col: tok.col };
}

function fileTarget(file: string): DefinitionTarget | null {
  try {
    return statSync(file).isFile() ? { file, line: 1, col: 1 } : null;
  } catch {
    return null;
  }
}

/** The file an `import` / `import script` declaration opens, or null when it is missing. */
function importedFile(ctx: Ctx, d: Decl): string | null {
  const path = d.pathTok!.text.slice(1, -1);
  const resolved = d.kind === "import_script"
    ? resolveScriptImportPath(ctx.file, path)
    : resolveImportPath(ctx.file, path, ctx.workspaceRoot);
  return fileTarget(resolved) ? resolved : null;
}

function nameTarget(ctx: Ctx, name: string, offset: number): DefinitionTarget | null {
  const d = visibleDecl(ctx.index, name, offset);
  if (!d) return null;
  if (d.kind === "import" || d.kind === "import_script") {
    const file = importedFile(ctx, d);
    return file ? fileTarget(file) : null;
  }
  return at(ctx.file, d.tok);
}

/** `alias.member`: an exported def / script / prompt / type of the imported module. */
function memberTarget(ctx: Ctx, head: string, offset: number, member: string): DefinitionTarget | null {
  const d = visibleDecl(ctx.index, head, offset);
  if (d?.kind !== "import") return null;
  const file = importedFile(ctx, d);
  if (!file) return null;
  const imported = indexSource(readFileSync(file, "utf8"), file);
  const target = imported?.decls.find(
    (m) => m.name === member && m.exported && MEMBER_KINDS.has(m.kind) && m.start === 0,
  );
  return target ? at(file, target.tok) : null;
}

/** An import path opens its file; elsewhere only a name inside `${…}` resolves. */
function stringTarget(ctx: Ctx, t: Token, offset: number): DefinitionTarget | null {
  const imp = ctx.index.decls.find((d) => d.pathTok === t);
  if (imp) {
    const file = importedFile(ctx, imp);
    return file ? fileTarget(file) : null;
  }
  const text = t.text;
  const rel = offset - t.offset;
  const open = text.lastIndexOf("${", rel);
  if (open === -1 || text.slice(open + 2, rel).includes("}")) return null;
  let a = rel;
  let b = rel;
  while (a > open + 2 && IDENT_CHAR.test(text[a - 1]!)) a -= 1;
  while (b < text.length && IDENT_CHAR.test(text[b]!)) b += 1;
  if (a === b || /[0-9]/.test(text[a]!)) return null;
  const name = text.slice(a, b);
  if (text[a - 1] !== ".") return nameTarget(ctx, name, t.offset + a);
  let h = a - 1;
  while (h > open + 2 && IDENT_CHAR.test(text[h - 1]!)) h -= 1;
  if (h === a - 1 || text[h - 1] === ".") return null;
  return memberTarget(ctx, text.slice(h, a - 1), t.offset + h, name);
}

/** `use KEY …`: the keys after `use` on a script or named-prompt header. */
function inUseClause(sig: Token[], i: number): boolean {
  for (let j = i - 1; j >= 0 && sig[j]!.kind === "ident" && sig[j]!.text !== "returns"; j -= 1) {
    if (sig[j]!.text === "use") return true;
  }
  return false;
}

/**
 * A key, not a reference: an `env { KEY }` entry, or a field / binding name
 * before `:` in a record literal, record type, or `env { NAME: … }`.
 */
function isKeyPosition(index: SourceIndex, i: number): boolean {
  const { sig } = index;
  const prev = sig[i - 1];
  const entryStart = !prev || prev.kind === "newline" || prev.text === "{" || prev.text === ",";
  if (!entryStart) return false;
  const next = sig[i + 1];
  if (next?.text === ":" || (next?.text === "?" && sig[i + 2]?.text === ":")) return true;
  const open = index.encl[i]!;
  return open !== -1 && sig[open]!.text === "{" && sig[open - 1]?.kind === "ident" && sig[open - 1]!.text === "env";
}
