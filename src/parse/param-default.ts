// Declaration-site parameter default (`name: T = DEFAULT`, parameter defaults),
// shared by the `def` header parser (`def-header.ts`) and the named-prompt header
// parser (`prompt-def.ts`). The default value takes the same forms as a `??`
// default / fold starting value and is read by the one shared reader
// (`parseCoalesceDefault`), so there is no second default grammar.

import type { CoalesceDefault } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { parseDefReturnType } from "../prompt-schema";
import { tokenize, type Token } from "./lexer";
import { parseCoalesceDefault } from "./data-literal";
import { fail, failTypeParse } from "./core";

/** A parameter is either optional (`T?`) or has a default, never both (rule 1). */
export const PARAM_DEFAULT_AND_OPTIONAL_MSG =
  "a parameter is either optional (T?) or has a default, not both";

/** The hint for an untyped default (`name = "x"`): a default needs a type. */
export function untypedParamDefaultMsg(name: string, defaultText: string): string {
  return `a parameter default needs a type: write ${name}: string = ${defaultText.trim()}`;
}

/**
 * Parse a parameter default (`name: T = DEFAULT`). The type is required (an
 * untyped `name = x` is `E_PARSE` with a hint) and must be definite (`name: T? =
 * x` is `E_PARSE`). `typeText` is the text between `:` and `=` (or `undefined`
 * when the parameter had no `:`); `defaultText` is the text right of `=`.
 * Returns the parsed definite type and the default value.
 */
export function parseParamDefault(
  filePath: string,
  name: string,
  typeText: string | undefined,
  defaultText: string,
  lineNo: number,
  col: number,
  defaultCol: number,
): { type: TypeExpr; value: CoalesceDefault } {
  if (typeText === undefined || typeText === "") {
    fail(filePath, untypedParamDefaultMsg(name, defaultText), lineNo, col);
  }
  if (/\?\s*$/.test(typeText)) {
    fail(filePath, PARAM_DEFAULT_AND_OPTIONAL_MSG, lineNo, col);
  }
  const parsed = parseDefReturnType(typeText);
  if (!parsed.ok) {
    failTypeParse(filePath, parsed.code, parsed.message, lineNo, col);
  }
  const toks = tokenize(defaultText, filePath, { startAt: { line: lineNo, col: defaultCol } }).filter(
    (t) => t.kind !== "newline" && t.kind !== "comment",
  );
  const eqTok: Token = { kind: "punct", text: "=", line: lineNo, col: defaultCol - 1, offset: 0 };
  const value = parseCoalesceDefault(toks, filePath, eqTok);
  return { type: parsed.type, value };
}
