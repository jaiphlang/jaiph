// Shared parser for the optional-value coalesce operator `<source> ?? <default>`
// (optional values, breaking). Used by every value position where an optional
// value can appear: `const` / `return` / `send` / `stdin` (Expr.coalesce), call
// arguments (Arg.coalesce), and `if` / `for` / match subjects (StepDef.coalesce).
// Inside a `${…}` string the coalesce is handled by the interpolation checker,
// not here.
//
// The source is a bare name or a dotted field path (`r.user.name`). The default
// is a literal (a quoted string keeps its quotes, a number / boolean its text),
// a bare name, or a record / array data literal. A call, prompt, inline script,
// nested `??`, or a parenthesised form is `E_PARSE`.

import type { Coalesce, CoalesceDefault, SourceLoc } from "../types";
import { fail } from "./core";
import { tokenize, type Token } from "./lexer";
import { parseDataLiteralTokens } from "./data-literal";

/** The `E_PARSE` message when a `??` default is not a literal or a name. */
export const COALESCE_DEFAULT_MSG = "?? default must be a literal or a name";

/**
 * Index of a top-level `??` punct token in `toks`, or -1. Depth tracks grouping
 * punctuation so a `??` inside a record/array/call default is not mistaken for
 * the operator. A string literal is one token, so a `??` inside a string is
 * never seen here.
 */
export function findCoalesceToken(toks: Token[]): number {
  let depth = 0;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (t.kind !== "punct") continue;
    if (t.text === "(" || t.text === "{" || t.text === "[" || t.text === "${") depth += 1;
    else if (t.text === ")" || t.text === "}" || t.text === "]") depth -= 1;
    else if (t.text === "??" && depth === 0) return i;
  }
  return -1;
}

/**
 * Parse the `<source>` tokens (left of `??`) as a bare name or a field path with
 * `.field` and `[index]` hops (array indexing / length). Type resolution is the
 * validator's; here only the shape is accepted.
 */
function parseSource(toks: Token[], filePath: string, opTok: Token): { source: string; loc: SourceLoc } {
  const first = toks[0];
  if (toks.length === 0 || first === undefined || first.kind !== "ident") {
    fail(filePath, "?? needs an optional value on the left (a name or a field path)", opTok.line, opTok.col);
  }
  let source = first.text;
  const malformed = (tok: Token): never =>
    fail(filePath, "?? needs an optional value on the left (a name or a field path)", tok.line, tok.col);
  let i = 1;
  while (i < toks.length) {
    const sep = toks[i]!;
    if (sep.kind === "punct" && sep.text === ".") {
      const field = toks[i + 1];
      if (field?.kind !== "ident") malformed(sep);
      // `.join(sep)` is an array join, a terminal field-path hop carrying a quoted
      // string or a name separator; preserve its verbatim text in the source string.
      const open = toks[i + 2];
      if (field!.text === "join" && open?.kind === "punct" && open.text === "(") {
        const sepTok = toks[i + 3];
        const close = toks[i + 4];
        if (
          !sepTok ||
          (sepTok.kind !== "string" && sepTok.kind !== "ident") ||
          close?.kind !== "punct" ||
          close.text !== ")"
        ) {
          malformed(sep);
        }
        source += `.join(${sepTok!.text})`;
        i += 5;
        continue;
      }
      source += `.${field!.text}`;
      i += 2;
      continue;
    }
    if (sep.kind === "punct" && sep.text === "[") {
      const idx = toks[i + 1];
      const close = toks[i + 2];
      // An index inside `[ … ]` must be a valid index; report that specifically
      // (e.g. `r.xs["a"] ?? ""`) rather than the generic missing-optional message.
      if (!idx || (idx.kind !== "ident" && idx.kind !== "number") || close?.kind !== "punct" || close.text !== "]") {
        fail(filePath, "an index must be a non-negative integer literal or a number-typed name", sep.line, sep.col);
      }
      source += `[${idx!.text}]`;
      i += 3;
      continue;
    }
    malformed(sep);
  }
  return { source, loc: { line: first.line, col: first.col } };
}

/**
 * Classify a single default token (an `if` / match subject default is one token:
 * a string / number / boolean literal or a bare name). `null` for anything else.
 */
export function singleTokenDefault(tok: Token): CoalesceDefault | null {
  if (tok.kind === "string" || tok.kind === "number") return { kind: "literal", raw: tok.text };
  if (tok.kind === "ident") {
    if (tok.text === "true" || tok.text === "false") return { kind: "literal", raw: tok.text };
    return { kind: "name", name: tok.text };
  }
  return null;
}

/** Parse the `<default>` tokens (right of `??`) into a {@link CoalesceDefault}. */
export function parseCoalesceDefault(toks: Token[], filePath: string, opTok: Token): CoalesceDefault {
  return parseDefault(toks, filePath, opTok);
}

/** Parse the `<default>` tokens (right of `??`) into a {@link CoalesceDefault}. */
function parseDefault(toks: Token[], filePath: string, opTok: Token): CoalesceDefault {
  const first = toks[0];
  if (toks.length === 0 || first === undefined) {
    fail(filePath, COALESCE_DEFAULT_MSG, opTok.line, opTok.col);
  }
  if (first.kind === "punct" && (first.text === "{" || first.text === "[")) {
    // A record / array default is parsed as a data literal (no calls / prompts).
    const value = parseDataLiteralTokens(toks, filePath);
    return { kind: "data_lit", value };
  }
  if (toks.length !== 1) {
    fail(filePath, COALESCE_DEFAULT_MSG, first.line, first.col);
  }
  if (first.kind === "string") {
    return { kind: "literal", raw: first.text };
  }
  if (first.kind === "number") {
    return { kind: "literal", raw: first.text };
  }
  if (first.kind === "ident") {
    if (first.text === "true" || first.text === "false") return { kind: "literal", raw: first.text };
    return { kind: "name", name: first.text };
  }
  fail(filePath, COALESCE_DEFAULT_MSG, first.line, first.col);
}

/**
 * Build a {@link Coalesce} from the value region's tokens, or `null` when there
 * is no top-level `??`. `toks` must be exactly the value tokens (callers slice
 * off any trailing body `{`).
 */
export function buildCoalesce(toks: Token[], filePath: string): Coalesce | null {
  const opIdx = findCoalesceToken(toks);
  if (opIdx === -1) return null;
  const opTok = toks[opIdx]!;
  const { source, loc } = parseSource(toks.slice(0, opIdx), filePath, opTok);
  const def = parseDefault(toks.slice(opIdx + 1), filePath, opTok);
  return { source, sourceLoc: loc, opLoc: { line: opTok.line, col: opTok.col }, default: def };
}

/**
 * Parse `<source> ?? <default>` from a single line of raw `text` starting at
 * `line`:`col`, or `null` when there is no top-level `??`. A `??` inside a string
 * literal lexes as part of that string token and is not an operator here.
 */
export function coalesceFromText(text: string, filePath: string, line: number, col: number): Coalesce | null {
  if (!text.includes("??")) return null;
  const toks = tokenize(text, filePath, { startAt: { line, col } }).filter((t) => t.kind !== "newline");
  return buildCoalesce(toks, filePath);
}
