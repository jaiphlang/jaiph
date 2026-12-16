// `${[ … ]}` comprehension interpolation parsing: a `[ … ]` comprehension inside a
// string, optionally followed by `.join(sep)` / `.length`. Split from
// `comprehension.ts` because it supplies the call-args parser to the comprehension
// (a filter may call a def / script), and `call-args.ts` itself depends on
// `comprehension.ts`.

import type { Expr } from "../types";
import { fail } from "./core";
import { decodeJoinSep } from "../field-path";
import { isPunct } from "./body-cursor";
import { parseCallRef } from "./call-args";
import { parseComprehensionFromTokens } from "./comprehension";
import { tokenize, type Token } from "./lexer";

/** The `E_PARSE` message for an illegal suffix after a `${[ … ]}` comprehension. */
const STRING_COMP_SUFFIX_MSG =
  "a comprehension in ${…} may be followed only by .join(sep) or .length";

/** What may follow the `]` of a `${[ … ]}` comprehension interpolation. */
export type StringComprehensionSuffix =
  | { kind: "none" }
  | { kind: "length" }
  | { kind: "join"; sep: string; sepIsName: boolean };

/** A parsed `${[ … ].join(sep)}` comprehension interpolation: the element expr plus its suffix. */
export interface ParsedStringComprehension {
  expr: Expr;
  suffix: StringComprehensionSuffix;
}

/**
 * Parse the inside of a `${ … }` comprehension interpolation (`inner`, the text
 * between the braces): a `[ … ]` comprehension optionally followed by `.join(sep)`
 * or `.length`. A bad shape is `E_PARSE`. The comprehension itself is parsed by the
 * shared token parser, so a `${…}` comprehension accepts exactly what a bracket
 * comprehension does, with the same field / source rules applied by the validator.
 */
export function parseStringComprehension(inner: string, filePath: string): ParsedStringComprehension {
  const toks = tokenize(inner, filePath);
  const first = toks[0];
  if (!first || !(first.kind === "punct" && first.text === "[")) {
    fail(filePath, STRING_COMP_SUFFIX_MSG, first?.line ?? 1, first?.col ?? 1);
  }
  let depth = 0;
  let closeIdx = -1;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (t.kind === "punct" && (t.text === "[" || t.text === "{" || t.text === "(")) depth += 1;
    else if (t.kind === "punct" && (t.text === "]" || t.text === "}" || t.text === ")")) {
      depth -= 1;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx === -1) fail(filePath, STRING_COMP_SUFFIX_MSG, first!.line, first!.col);
  const expr = parseComprehensionFromTokens(toks.slice(0, closeIdx + 1), inner, filePath, parseCallRef);
  const suffix = parseJoinLengthSuffix(toks.slice(closeIdx + 1), filePath, first!);
  return { expr, suffix };
}

/** Parse the `.join(sep)` / `.length` suffix (or none) after a `${[ … ]}` comprehension. */
function parseJoinLengthSuffix(toks: Token[], filePath: string, anchor: Token): StringComprehensionSuffix {
  if (toks.length === 0) return { kind: "none" };
  const bad = (): never => fail(filePath, STRING_COMP_SUFFIX_MSG, toks[0]?.line ?? anchor.line, toks[0]?.col ?? anchor.col);
  if (!isPunct(toks[0], ".")) bad();
  const name = toks[1];
  if (name?.kind !== "ident") bad();
  if (name.text === "length" && toks.length === 2) return { kind: "length" };
  if (name.text === "join" && isPunct(toks[2], "(") && isPunct(toks[toks.length - 1], ")") && toks.length === 5) {
    const sep = toks[3]!;
    if (sep.kind === "string") return { kind: "join", sep: decodeJoinSep(sep.text.slice(1, -1)), sepIsName: false };
    if (sep.kind === "ident") return { kind: "join", sep: sep.text, sepIsName: true };
  }
  return bad();
}
