import type { CoalesceDefault, StepDef } from "../types";
import { printType, type TypeExpr } from "../prompt-schema";
import type { Token } from "./lexer";
import { fail } from "./core";
import { closingParen, parseParamList } from "./param-list";
import { parseTypeAt } from "./type-expr";
import { declHead, isPunct, keyOf } from "./body-cursor";

// Def-header parsing shared by the module-level def parser (`defs.ts`) and the
// nested-def handler in `stmt-decl.ts`. Kept in a leaf off `defs.ts` so the
// def-body statement modules can reuse it without an import cycle through
// `defs.ts` (which pulls the recursive body parser `parseBraceBlockBody` from
// workflow-brace).

export interface DefHeader {
  name: string;
  params: string[];
  exported: boolean;
  /** Declared return type (`def name(params): T { … }`; an `optional` node for `T?`), absent when untyped. */
  returnType?: TypeExpr;
  /** Declared parameter types by name (an `optional` node for `x: T?`); absent when none. */
  paramTypes?: Record<string, TypeExpr>;
  /** Defaults for parameters written `name: T = value` (parameter defaults), by name. */
  paramDefaults?: Record<string, CoalesceDefault>;
}

/**
 * Parse a `[export] def name(params)[: T] {` header from line `raw` and its
 * tokens (`BodyCursor.lineTokensOf`; a trailing `# …` comment already cut off
 * `raw` is ignored). The parameter list runs to its matching `)`; an optional
 * `: type_expr` return annotation sits between `)` and the body `{`.
 */
export function parseDefHeader(filePath: string, raw: string, lineNo: number, lineToks: Token[]): DefHeader {
  const contentEnd = raw.trimEnd().length;
  const toks = lineToks.filter((t) => t.col - 1 < contentEnd);
  const head = declHead(toks, "def");
  const openIdx = head?.name.kind === "ident" && isPunct(toks[head.at + 2], "(") ? head.at + 2 : -1;
  const closeIdx = openIdx === -1 ? -1 : closingParen(toks, openIdx);
  const name = head?.name.text;

  if (closeIdx !== -1 && closeIdx === toks.length - 1) {
    fail(
      filePath,
      `def declarations require braces: def ${name}() { … } or def ${name}(params) { … }`,
      lineNo,
    );
  }

  // Optional `: type_expr` return annotation between `)` and `{`. A trailing `?`
  // (`def f(): T?`) makes the return optional (optional values).
  let returnType: TypeExpr | undefined;
  let braceIdx = closeIdx + 1;
  if (closeIdx !== -1 && isPunct(toks[closeIdx + 1], ":")) {
    const colon = toks[closeIdx + 1]!;
    const first = toks[closeIdx + 2];
    if (!first || (isPunct(first, "{") && closeIdx + 2 === toks.length - 1)) {
      // A lone `{` may also be a record type opened across lines, which a def
      // header cannot hold: name the fix for that reading too.
      const multiLine = first ? "; a return type must fit on the def line, so name a longer record with type R = { … }" : "";
      fail(filePath, `def return type is empty: write the type after ':' (def ${name}(): Review { … })${multiLine}`, lineNo, colon.col);
    }
    const parsed = parseTypeAt(filePath, toks, closeIdx + 2, "allow");
    const stray = toks[parsed.next];
    if (stray && !isPunct(stray, "{") && toks.slice(parsed.next + 1).some((t) => isPunct(t, "{"))) {
      // The brace is there; something sits between the type and it (`def f(): string] {`).
      fail(filePath, `unexpected "${stray.text}" after the type`, lineNo, stray.col);
    }
    if (!isPunct(toks[parsed.next], "{")) {
      fail(filePath, `def declarations require braces: def ${name}(): ${printType(parsed.type)} { … }`, lineNo, colon.col);
    }
    returnType = parsed.type;
    braceIdx = parsed.next;
  }

  if (!head || closeIdx === -1 || !isPunct(toks[braceIdx], "{")) {
    const loose = keyOf(head?.name);
    if (loose !== undefined) {
      // After `)` with non-brace, non-annotation text (`def f() Review {`): a
      // return type needs a leading colon.
      const after = toks[braceIdx];
      if (closeIdx !== -1 && after) {
        const trailing = raw.slice(after.col - 1, contentEnd);
        fail(
          filePath,
          `def return type needs a colon: def ${loose}(): ${trailing.replace(/\s*\{.*$/, "").trim()} { … }`,
          lineNo,
          after.col,
        );
      }
      fail(
        filePath,
        `def declarations require parentheses: def ${loose}() { … } or def ${loose}(params) { … }`,
        lineNo,
      );
    }
    fail(filePath, "invalid def declaration", lineNo);
  }

  if (braceIdx !== toks.length - 1) {
    fail(filePath, "expected newline after '{'", lineNo);
  }

  // Parameters (`def apply(r: Review, note: string?, n: number = 1)`): each type
  // goes through the type parser; an unannotated parameter stays required
  // `string` (absent from `paramTypes`).
  const paramTypes: Record<string, TypeExpr> = {};
  const paramDefaults: Record<string, CoalesceDefault> = {};
  const params = parseParamList(filePath, raw, toks.slice(openIdx + 1, closeIdx), lineNo, { types: true, defaults: true });
  for (const p of params) {
    if (p.type !== undefined) paramTypes[p.name] = p.type;
    if (p.default !== undefined) paramDefaults[p.name] = p.default;
  }

  return {
    name: head.name.text,
    params: params.map((p) => p.name),
    exported: head.at === 1,
    ...(returnType !== undefined ? { returnType } : {}),
    ...(Object.keys(paramTypes).length > 0 ? { paramTypes } : {}),
    ...(Object.keys(paramDefaults).length > 0 ? { paramDefaults } : {}),
  };
}

/** Drop trailing `blank_line` trivia steps (whitespace before the closing brace). */
export function stripTrailingBlankLines(steps: StepDef[]): void {
  while (steps.length > 0) {
    const last = steps[steps.length - 1];
    if (last.type === "trivia" && last.kind === "blank_line") {
      steps.pop();
    } else {
      break;
    }
  }
}
