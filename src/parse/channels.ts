import type { ChannelDef, DefRef } from "../types";
import type { Token } from "./lexer";
import { parseTypeExpr } from "../prompt-schema";
import { fail, failTypeParse, isRef } from "./core";
import { adjacent, isPunct, tokenizeLine } from "./body-cursor";

const INVALID_CHANNEL =
  "invalid channel declaration; expected: channel <name> or channel <name> -> <def>";

/** A route target: `name` or `alias.name`, written without spaces. */
function isRefTokens(piece: Token[]): boolean {
  if (piece.length === 1) return piece[0]!.kind === "ident";
  if (piece.length !== 3) return false;
  const [a, dot, b] = piece as [Token, Token, Token];
  return a.kind === "ident" && isPunct(dot, ".") && b.kind === "ident" && adjacent(a, dot) && adjacent(dot, b);
}

/** Split tokens at `,` punctuation. */
function splitAtCommas(toks: Token[]): Token[][] {
  const pieces: Token[][] = [[]];
  for (const tok of toks) {
    if (isPunct(tok, ",")) pieces.push([]);
    else pieces[pieces.length - 1]!.push(tok);
  }
  return pieces;
}

/**
 * Index in `toks` of the top-level `->` route arrow, scanning from `from`. Brace
 * / bracket / paren groups inside a payload type are skipped so the arrow is the
 * route separator, never one inside the type. -1 when there is none.
 */
function routeArrowIndex(toks: Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (t.kind !== "punct") continue;
    if (t.text === "{" || t.text === "[" || t.text === "(") depth += 1;
    else if (t.text === "}" || t.text === "]" || t.text === ")") depth -= 1;
    else if (depth === 0 && t.text === "->") return i;
  }
  return -1;
}

/**
 * `channel <name> [: <Type>] [-> target1, target2, ...]` on line `raw`. The
 * optional `: <Type>` payload annotation (typed-records 9/11) is any `type_expr`
 * (a named type, scalar, enum, record, or array); it is parsed with the shared
 * grammar and resolved by the validator. Locations come from the token positions.
 */
export function parseChannelLine(
  filePath: string,
  raw: string,
  lineNo: number,
  toks: Token[] = tokenizeLine(filePath, raw, lineNo),
): ChannelDef {
  const [kw, nameTok] = toks;
  if (kw?.text !== "channel" || nameTok?.kind !== "ident" || adjacent(kw, nameTok)) {
    fail(filePath, INVALID_CHANNEL, lineNo, 1);
  }
  const name = nameTok.text;
  const loc = { line: lineNo, col: nameTok.col };

  // Optional `: <Type>` payload annotation immediately after the name.
  let payloadType: ChannelDef["payloadType"];
  let afterIdx = 2;
  if (isPunct(toks[2], ":")) {
    const colonTok = toks[2]!;
    const arrowIdx = routeArrowIndex(toks, 3);
    const typeToks = toks.slice(3, arrowIdx >= 0 ? arrowIdx : undefined);
    const lastTok = typeToks[typeToks.length - 1];
    const typeEnd = arrowIdx >= 0 ? toks[arrowIdx]!.col - 1 : lastTok ? lastTok.col - 1 + lastTok.text.length : colonTok.col;
    const typeText = raw.slice(colonTok.col, typeEnd).trim();
    if (typeText === "") {
      fail(filePath, "channel payload type is empty; write: channel <name>: <Type>", lineNo, colonTok.col);
    }
    const parsed = parseTypeExpr(typeText);
    if (!parsed.ok) {
      failTypeParse(filePath, parsed.code, parsed.message, lineNo, colonTok.col + 1);
    }
    payloadType = parsed.type;
    afterIdx = arrowIdx >= 0 ? arrowIdx : toks.length;
  }

  const arrow = toks[afterIdx];
  const routed = isPunct(arrow, "->") && (payloadType !== undefined || !adjacent(nameTok, arrow!));
  if ((afterIdx < toks.length && !routed) || (!payloadType && toks.length > 2 && !routed)) {
    fail(filePath, INVALID_CHANNEL, lineNo, 1);
  }
  if (!routed) {
    return payloadType !== undefined ? { name, payloadType, loc } : { name, loc };
  }

  const targets = toks.slice(afterIdx + 1);
  if (targets.length === 0) {
    fail(filePath, "channel route requires at least one target def after ->", lineNo, 1);
  }
  const pieces = splitAtCommas(targets);
  if (!pieces.every(isRefTokens)) {
    // Name the first malformed target as written between the commas.
    const text = raw.slice(arrow!.col + 1).trim();
    const bad = text.split(/\s*,\s*/).map((t) => t.trim()).find((t) => !t || !isRef(t)) ?? text;
    fail(filePath, `invalid def reference in channel route: "${bad}"`, lineNo, 1);
  }
  const routes: DefRef[] = pieces.map((piece) => {
    const value = piece.map((t) => t.text).join("");
    return { value, loc: { line: lineNo, col: piece[0]!.col } };
  });
  return payloadType !== undefined ? { name, payloadType, routes, loc } : { name, routes, loc };
}
