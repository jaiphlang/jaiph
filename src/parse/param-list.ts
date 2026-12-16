// Parameter lists of `def`, named-`prompt` and `mock def|script` headers, read
// from the header line's tokens. A parameter is `name`, `name: T` (`T?` marks it
// optional) or `name: T = DEFAULT` (parameter defaults). The type goes through
// the one type parser (`type-expr.ts`) and the default through the shared `??`
// default reader (`parseCoalesceDefault`), so neither has a second grammar.

import type { CoalesceDefault } from "../types";
import type { TypeExpr } from "../prompt-schema";
import type { Token } from "./lexer";
import { fail, isJaiphKeyword } from "./core";
import { isPunct } from "./body-cursor";
import { parseCoalesceDefault } from "./data-literal";
import { parseTypeSpan } from "./type-expr";

/** A parameter is either optional (`T?`) or has a default, never both (rule 1). */
export const PARAM_DEFAULT_AND_OPTIONAL_MSG =
  "a parameter is either optional (T?) or has a default, not both";

/** The hint for an untyped default (`name = "x"`): a default needs a type. */
export function untypedParamDefaultMsg(name: string, defaultText: string): string {
  return `a parameter default needs a type: write ${name}: string = ${defaultText.trim()}`;
}

export interface ParamDecl {
  name: string;
  /** Declared type; an `optional` node for `name: T?`. Absent when untyped. */
  type?: TypeExpr;
  /** Declared default (`name: T = value`). */
  default?: CoalesceDefault;
}

export interface ParamListOptions {
  /**
   * `true`: `name: T` is a typed parameter (def headers). A string: a typed
   * parameter without a default fails with that message at column 1 (named
   * prompts). Absent: every type fails (mock defs: bare names only).
   */
  types?: true | string;
  /** Accept `name: T = value` defaults (def and named-prompt headers). */
  defaults?: boolean;
  /**
   * Named-prompt parameters are free text substitution names: they may shadow
   * a keyword (`log`) and are not deduplicated.
   */
  lenientNames?: boolean;
}

/** Split `toks` at top-level `,` (outside `{}` / `[]` / `()`). */
function splitParams(toks: Token[]): Token[][] {
  const out: Token[][] = [[]];
  let depth = 0;
  for (const t of toks) {
    if (isPunct(t, "{") || isPunct(t, "[") || isPunct(t, "(")) depth += 1;
    else if (isPunct(t, "}") || isPunct(t, "]") || isPunct(t, ")")) depth -= 1;
    if (depth === 0 && isPunct(t, ",")) out.push([]);
    else out[out.length - 1]!.push(t);
  }
  return out;
}

/** Index of the first top-level punctuation `text` in `toks`, or -1. */
function topLevel(toks: Token[], text: string): number {
  let depth = 0;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (isPunct(t, "{") || isPunct(t, "[") || isPunct(t, "(")) depth += 1;
    else if (isPunct(t, "}") || isPunct(t, "]") || isPunct(t, ")")) depth -= 1;
    else if (depth === 0 && isPunct(t, text)) return i;
  }
  return -1;
}

/** Source text of `toks` (one line), from line `raw` by column. */
function textOf(raw: string, toks: Token[]): string {
  const first = toks[0];
  const last = toks[toks.length - 1];
  return first && last ? raw.slice(first.col - 1, last.col - 1 + last.text.length) : "";
}

/**
 * Parse the parameter tokens between `(` and `)` on line `raw` (`toks` carry
 * that line's columns). Names are validated and deduplicated; an optional or
 * defaulted parameter must come after every required one (rule 2).
 */
export function parseParamList(
  filePath: string,
  raw: string,
  toks: Token[],
  lineNo: number,
  opts: ParamListOptions = {},
): ParamDecl[] {
  if (toks.length === 0) return [];
  const out: ParamDecl[] = [];
  const seen = new Set<string>();
  let sawOptional = false;
  for (const piece of splitParams(toks)) {
    if (piece.length === 0) fail(filePath, "empty parameter name in parameter list", lineNo);
    const col = piece[0]!.col;
    const eqIdx = topLevel(piece, "=");
    const decl = eqIdx === -1 ? piece : piece.slice(0, eqIdx);
    const colonIdx = topLevel(decl, ":");
    const name = textOf(raw, colonIdx === -1 ? decl : decl.slice(0, colonIdx));
    const typeToks = colonIdx === -1 ? undefined : decl.slice(colonIdx + 1);
    // Optionality is written on the type (`name: string?`), never on the name
    // (`name?` or `name?: T`): there is no untyped optional form (rule 1).
    if (name.endsWith("?")) fail(filePath, "optional is written on the type: name: string?", lineNo, col);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      fail(filePath, `invalid parameter name "${name}"; must be an identifier`, lineNo);
    }
    if (!opts.lenientNames) {
      if (isJaiphKeyword(name)) fail(filePath, `parameter name "${name}" is a reserved keyword`, lineNo);
      if (seen.has(name)) fail(filePath, `duplicate parameter name "${name}"`, lineNo);
      seen.add(name);
    }
    if (eqIdx !== -1) {
      // `name: T = value` — a defaulted parameter is an optional call slot, so it
      // joins the trailing optional group.
      if (!opts.defaults) {
        fail(
          filePath,
          "default values are not supported; make the parameter optional (name: T?) and write ?? at the use site",
          lineNo,
          col,
        );
      }
      const eqTok = piece[eqIdx]!;
      const defaultToks = piece.slice(eqIdx + 1);
      if (typeToks === undefined || typeToks.length === 0) {
        fail(filePath, untypedParamDefaultMsg(name, textOf(raw, defaultToks)), lineNo, col);
      }
      if (isPunct(typeToks[typeToks.length - 1], "?")) fail(filePath, PARAM_DEFAULT_AND_OPTIONAL_MSG, lineNo, col);
      const type = parseTypeSpan(filePath, decl, colonIdx + 1, decl.length, "reject");
      out.push({ name, type, default: parseCoalesceDefault(defaultToks, filePath, eqTok) });
      sawOptional = true;
      continue;
    }
    if (typeToks !== undefined && opts.types === undefined) {
      fail(filePath, "parameters are bare names; default values and types are not supported", lineNo, col);
    }
    // A parameter is optional when its type carries a trailing `?`; an untyped
    // parameter is a required string.
    const isOptional = typeToks !== undefined && isPunct(typeToks[typeToks.length - 1], "?");
    if (isOptional) sawOptional = true;
    else if (sawOptional) fail(filePath, "optional parameters must come after required ones", lineNo, col);
    if (typeToks === undefined) {
      out.push({ name });
      continue;
    }
    if (typeToks.length === 0) fail(filePath, `parameter "${name}" has an empty type after ':'`, lineNo, col);
    if (opts.types !== true) fail(filePath, opts.types!, lineNo);
    out.push({ name, type: parseTypeSpan(filePath, decl, colonIdx + 1, decl.length, "allow") });
  }
  return out;
}

/** Index of the `)` that closes the `(` at `toks[open]`, or -1. */
export function closingParen(toks: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < toks.length; i += 1) {
    if (isPunct(toks[i], "(")) depth += 1;
    else if (isPunct(toks[i], ")") && --depth === 0) return i;
  }
  return -1;
}
