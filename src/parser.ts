// Public parse API for code OUTSIDE the parse package. Per
// docs/agent-analyzability.md, outsiders import the parse slice only through
// this entry (src/parser.ts), never src/parse/** internals. The surface is
// re-exported explicitly — no `export *` barrel of the whole tree. The module
// scan itself lives in the private sibling `src/parse/parse-module.ts`.
//
// `parsejaiph` / `parsejaiphWithTrivia` are re-bound as writable `export const`
// data properties (not `export … from`, which compiles to a getter-only
// binding). Callers read them dynamically off this module's exports, and the
// pipeline purity tests spy on `parser.parsejaiph` by reassigning it — both need
// a writable property here.
import {
  parsejaiph as parsejaiphImpl,
  parsejaiphWithTrivia as parsejaiphWithTriviaImpl,
} from "./parse/parse-module";
export type { ParseResult, Token } from "./parse/parse-module";
export const parsejaiph = parsejaiphImpl;
export const parsejaiphWithTrivia = parsejaiphWithTriviaImpl;
// The lossless tokenizer, for tools that read source positions (go to declaration).
export { tokenize } from "./parse/parse-module";
export { configValueHasInterpolation } from "./parse/metadata";
export {
  matchSendOperator,
  isJaiphInterpolationRef,
  MODULE_FIELDS,
  isReservedBuiltinName,
  encodeQuoted,
  literalText,
} from "./parse/core";
export { createTrivia } from "./parse/trivia";
export type { NodeTrivia, Trivia } from "./parse/trivia";
export {
  scriptShebangIsBash,
  resolveInterpreterFromShebang,
} from "./parse/script-bash";
export {
  findJaiphInterpolation,
  jaiphInterpolationInScriptMessage,
  langToShebang,
  parseCallRef,
  parseNestedCallArg,
  shebangForLang,
  type NestedCallArg,
} from "./parse/scripts";
export { canonicalizeTripleQuotedString } from "./parse/triple-quote";
export {
  extractInlineCaptures,
  parseStringComprehension,
  scanInlineCaptures,
  scanStringComprehensions,
  validateInterpolation,
} from "./parse/validate-string-content";
export type {
  InlineCapture,
  InlineCaptureMatch,
  ParsedStringComprehension,
  StringComprehensionMatch,
  StringComprehensionSuffix,
} from "./parse/validate-string-content";
