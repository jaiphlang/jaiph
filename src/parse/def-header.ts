import type { CoalesceDefault, StepDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { parseDefReturnType } from "../prompt-schema";
import type { Token } from "./lexer";
import { fail, failTypeParse, parseParamList } from "./core";
import { parseParamDefault } from "./param-default";
import { declHead, isPunct, keyOf } from "./body-cursor";

// Def-header parsing shared by the module-level def parser (`defs.ts`) and the
// nested-def handler in `stmt-decl.ts`. Kept in a leaf that imports only
// `core` so the def-body statement modules can reuse it without an import
// cycle through `defs.ts` (which pulls the recursive body parser
// `parseBraceBlockBody` from workflow-brace).

export interface DefHeader {
  name: string;
  params: string[];
  exported: boolean;
  /** Declared return type (`def name(params): T { … }`), absent when untyped. */
  returnType?: TypeExpr;
  /** Set when the declared return type is optional (`def f(): T?`). */
  returnTypeOptional?: boolean;
  /** Declared parameter types (`def apply(r: Review, note)`), by name; absent when none. */
  paramTypes?: Record<string, TypeExpr>;
  /**
   * Names of parameters declared optional with a trailing `?` (`def f(x: T?)`,
   * optional parameters). Such a parameter may be omitted at the entry; absent
   * when no parameter is optional.
   */
  paramOptional?: string[];
  /** Defaults for parameters written `name: T = value` (parameter defaults), by name. */
  paramDefaults?: Record<string, CoalesceDefault>;
}

/**
 * Split the text after `)` into an optional `: type_expr` return annotation and
 * the remaining text that must open the body (`{ …`). Returns `null` when there
 * is no `:` return annotation (the caller then checks the body brace as before).
 * The body `{` is the first `{` at bracket depth 0 that follows some type
 * content, so an inline record return type (`{ a: string }`) is matched whole and
 * its own `{` is never mistaken for the body opener.
 */
function splitReturnAnnotation(after: string): { typeText: string; bodyRest: string } | null {
  const colonIdx = after.indexOf(":");
  if (colonIdx === -1 || after.slice(0, colonIdx).trim() !== "") return null;
  let depth = 0;
  let seenContent = false;
  for (let i = colonIdx + 1; i < after.length; i += 1) {
    const ch = after[i]!;
    if (ch === "{" && depth === 0 && seenContent) {
      return { typeText: after.slice(colonIdx + 1, i), bodyRest: after.slice(i) };
    }
    if (ch === "{" || ch === "[") {
      depth += 1;
      seenContent = true;
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
    } else if (!/\s/.test(ch)) {
      seenContent = true;
    }
  }
  return { typeText: after.slice(colonIdx + 1), bodyRest: "" };
}

/**
 * Parse a `[export] def name(params)[: T] {` header from line `raw` and its
 * tokens (`BodyCursor.lineTokensOf`). The parameter list runs to the first `)`;
 * an optional `: type_expr` return annotation (typed-records 6/11) sits between
 * `)` and `{`.
 */
export function parseDefHeader(filePath: string, raw: string, lineNo: number, toks: Token[]): DefHeader {
  const head = declHead(toks, "def");
  const open = head?.name.kind === "ident" ? toks[head.at + 2] : undefined;
  const close = isPunct(open, "(") ? raw.indexOf(")", open!.col) : -1;
  const after = close === -1 ? "" : raw.slice(close + 1);
  const name = head?.name.text;

  if (close !== -1 && after.trim() === "") {
    fail(
      filePath,
      `def declarations require braces: def ${name}() { … } or def ${name}(params) { … }`,
      lineNo,
    );
  }

  // Optional `: type_expr` return annotation between `)` and `{`. A trailing `?`
  // (`def f(): T?`) makes the return optional (optional values).
  let returnType: TypeExpr | undefined;
  let returnTypeOptional = false;
  let braceText = after;
  if (close !== -1) {
    const ann = splitReturnAnnotation(after);
    if (ann) {
      const colonCol = close + 1 + after.indexOf(":") + 1;
      const typeText = ann.typeText.trim();
      if (typeText === "") {
        fail(filePath, `def return type is empty: write the type after ':' (def ${name}(): Review { … })`, lineNo, colonCol);
      }
      const parsed = parseDefReturnType(typeText);
      if (!parsed.ok) {
        failTypeParse(filePath, parsed.code, parsed.message, lineNo, colonCol + 1);
      }
      if (!/^\s*\{/.test(ann.bodyRest)) {
        fail(filePath, `def declarations require braces: def ${name}(): ${typeText} { … }`, lineNo, colonCol);
      }
      returnType = parsed.type;
      returnTypeOptional = parsed.optional;
      braceText = ann.bodyRest;
    }
  }

  const brace = close === -1 ? null : /^\s*\{/.exec(braceText);
  if (!head || !brace) {
    const loose = keyOf(head?.name);
    if (loose !== undefined) {
      // After `)` with non-brace, non-annotation text (`def f() Review {`): a
      // return type needs a leading colon.
      const trailing = braceText.trim();
      if (trailing !== "" && !trailing.startsWith("{")) {
        const trailCol = close + 1 + (braceText.length - braceText.trimStart().length) + 1;
        fail(
          filePath,
          `def return type needs a colon: def ${loose}(): ${trailing.replace(/\s*\{.*$/, "").trim()} { … }`,
          lineNo,
          trailCol,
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

  if (braceText.slice(brace[0].length).trim() !== "") {
    fail(filePath, "expected newline after '{'", lineNo);
  }

  // Parameter types (`def apply(r: Review, note)`): a `name: type_expr`
  // annotation is parsed through the shared grammar and collected by name. A
  // trailing `?` (`def f(x: T?)`, optional parameters) marks the parameter
  // optional and is recorded separately; the stored type is the definite `T`. An
  // unannotated parameter stays required `string` (absent from both maps).
  const paramTypes: Record<string, TypeExpr> = {};
  const paramOptional: string[] = [];
  const paramDefaults: Record<string, CoalesceDefault> = {};
  const params = parseParamList(
    filePath,
    raw.slice(open!.col, close),
    lineNo,
    open!.col + 1,
    (paramName, typeText, typeLineNo, typeCol) => {
      const parsed = parseDefReturnType(typeText);
      if (!parsed.ok) {
        failTypeParse(filePath, parsed.code, parsed.message, typeLineNo, typeCol);
      }
      paramTypes[paramName] = parsed.type;
      if (parsed.optional) paramOptional.push(paramName);
    },
    (paramName, typeText, defaultText, defLineNo, col, defaultCol) => {
      const { type, value } = parseParamDefault(filePath, paramName, typeText, defaultText, defLineNo, col, defaultCol);
      paramTypes[paramName] = type;
      paramDefaults[paramName] = value;
    },
  );

  return {
    name: head.name.text,
    params,
    exported: head.at === 1,
    ...(returnType !== undefined ? { returnType } : {}),
    ...(returnTypeOptional ? { returnTypeOptional: true } : {}),
    ...(Object.keys(paramTypes).length > 0 ? { paramTypes } : {}),
    ...(paramOptional.length > 0 ? { paramOptional } : {}),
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
