import type { Expr, StepDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { createTrivia, type Trivia } from "./trivia";
import { fail, isJaiphInterpolationRef, rejectTrailingContent } from "./core";
import { firstToken } from "./slice-lexer";
import { parseCallRef } from "./call-args";
import { lineContentOffset, parseReturnsAt } from "./returns-clause";
import { dedentTripleQuotedBody, readTripleQuoteBlock, tripleQuoteBodyToRaw } from "./triple-quote";
import { validateInterpolation } from "./interpolation-check";
import type { BodyCursor } from "./body-cursor";

/**
 * Prompt body source tag stored in trivia.
 * - "string"        → single-line `"..."`
 * - "identifier"    → bare identifier after `prompt`
 * - "triple_quoted" → triple-quote `"""..."""` block
 */
export type PromptBodyKind = "string" | "identifier" | "triple_quoted";

/** True when the line after the one at `at` exists. */
function hasNextLine(cursor: BodyCursor, at: number): boolean {
  return !cursor.atEnd(cursor.next(at));
}

/**
 * The optional `returns` clause after a prompt body. `rest` is the text after
 * the body on the line at `at` (def-body callers have already dropped a
 * trailing comment) and `restOffset` its source offset. A lone `\` continues
 * onto the next line. Returns the type, if any, and the position after the
 * clause; anything else after the body is `E_PARSE`.
 */
function promptReturnsTail(
  cursor: BodyCursor,
  at: number,
  rest: string,
  restOffset: number,
  what: "string" | "body",
  inField: boolean,
): { returns?: TypeExpr; next: number; rest?: string } {
  let lineAt = at;
  let text = rest;
  let offset = restOffset;
  while (text.trim() === "\\" && hasNextLine(cursor, lineAt)) {
    lineAt = cursor.next(lineAt);
    text = cursor.text(lineAt);
    offset = lineAt;
  }
  const trimmed = text.trim();
  if (trimmed === "") return { next: cursor.next(lineAt) };
  if (/^returns\b/.test(trimmed)) {
    return parseReturnsAt(cursor, offset + (text.length - text.trimStart().length), inField);
  }
  fail(
    cursor.filePath,
    `after prompt ${what} expected keyword "returns" with a type (e.g. returns { type: string }) or end of line`,
    cursor.lineNo(at),
    1,
  );
}

/**
 * Source offset of `promptArg` (the text after the `prompt` keyword) on the
 * line at `at`, searching from the keyword column `promptCol`.
 */
function promptArgOffset(cursor: BodyCursor, at: number, promptArg: string, promptCol: number): number {
  const line = cursor.text(at);
  const idx = line.indexOf(promptArg, Math.max(0, promptCol - 1));
  return at + (idx === -1 ? line.lastIndexOf(promptArg) : idx);
}

/**
 * Parse a prompt triple-quoted block, allowing an optional `returns T` on the
 * closing `"""` line or on the line after it.
 */
function parsePromptTripleQuoteBlock(
  cursor: BodyCursor,
  at: number,
  openText: string,
  inField: boolean,
): { body: string; next: number; returns?: TypeExpr; rest?: string } {
  const { body, next, closeLine, closeAt, afterClose, rawBody, bodyLine } = readTripleQuoteBlock(cursor, at, openText);
  validateInterpolation(rawBody, cursor.filePath, bodyLine, 1, "prompt");
  if (afterClose.length === 0) {
    if (!/^returns\b/.test(cursor.text(next).trim())) return { body, next };
    return { body, ...parseReturnsAt(cursor, lineContentOffset(cursor, next), inField) };
  }
  if (/^returns\b/.test(afterClose)) {
    const closeText = cursor.text(closeAt);
    return { body, ...parseReturnsAt(cursor, closeAt + closeText.indexOf("returns", closeText.indexOf('"""') + 3), inField) };
  }
  fail(
    cursor.filePath,
    'closing """ must be alone, or followed by returns { ... } (same line)',
    closeLine,
  );
}

/**
 * Parse a prompt step (captured or uncaptured) on the line at `at`. Returns
 * an `exec` step whose `body` is an `Expr` with `kind: "prompt"`, and the
 * position after the step's last line.
 *
 * Supports three body forms:
 *   1. Single-line string literal: prompt "text"
 *   2. Bare identifier: prompt myVar
 *   3. Triple-quoted block: prompt """ ... """
 *
 * `inField` is set for a record-literal field value: a `,` / `}` after the
 * `returns` type is left for the literal reader and returned as `rest`.
 */
export function parsePromptStep(
  cursor: BodyCursor,
  at: number,
  promptArg: string,
  promptCol: number,
  captureName?: string,
  trivia: Trivia = createTrivia(),
  inField = false,
): { step: StepDef; next: number; rest?: string } {
  const filePath = cursor.filePath;
  const lineNo = cursor.lineNo(at);

  // --- Reject script fences for prompts (''' now, ``` previously) ---
  if (promptArg.startsWith("'''") || promptArg.startsWith("```")) {
    fail(
      filePath,
      'prompt blocks use triple quotes: prompt """..."""; script bodies use triple single quotes',
      lineNo,
      promptCol,
    );
  }

  const stepLoc = { line: lineNo, col: promptCol };

  const buildStep = (
    body: Expr,
    bodyTrivia: { bodyKind?: PromptBodyKind; bodyIdentifier?: string; rawBody?: string },
    next: number,
    rest?: string,
  ): { step: StepDef; next: number; rest?: string } => {
    trivia.setNode(body, {
      ...(bodyTrivia.bodyKind ? { bodyKind: bodyTrivia.bodyKind } : {}),
      ...(bodyTrivia.bodyIdentifier ? { bodyIdentifier: bodyTrivia.bodyIdentifier } : {}),
      ...(bodyTrivia.rawBody !== undefined ? { rawBody: bodyTrivia.rawBody } : {}),
    });
    const step: StepDef = {
      type: "exec",
      body,
      ...(captureName ? { captureName } : {}),
      loc: stepLoc,
    };
    return { step, next, ...(rest !== undefined ? { rest } : {}) };
  };

  // --- Case 1: Triple-quoted block ---
  if (promptArg.startsWith('"""')) {
    const { body, next, returns, rest } = parsePromptTripleQuoteBlock(cursor, at, promptArg, inField);
    const raw = tripleQuoteBodyToRaw(dedentTripleQuotedBody(body));
    const expr: Expr = { kind: "prompt", raw, loc: stepLoc, ...(returns !== undefined ? { returns } : {}) };
    return buildStep(expr, { bodyKind: "triple_quoted", rawBody: body }, next, rest);
  }

  // --- Case 2: String literal ---
  if (promptArg.startsWith('"')) {
    const str = firstToken(filePath, promptArg)!;
    if (str.kind !== "string") {
      fail(filePath, 'multiline prompt strings are no longer supported; use a triple-quoted block instead: prompt """...""""', lineNo, promptCol);
    }
    const promptRaw = str.text;
    // Source column of the body: the first `"` at/after the body anchor
    // (`promptCol` is the `prompt` keyword for a step, the char past `=` for a
    // named prompt def). The string is the first quoted run after it.
    const qCol = cursor.text(at).indexOf('"', promptCol - 1);
    validateInterpolation(promptRaw.slice(1, -1), filePath, lineNo, qCol + 2, "prompt");
    const argAt = promptArgOffset(cursor, at, promptArg, promptCol);
    const rest = promptArg.slice(promptRaw.length);
    const tail = promptReturnsTail(cursor, at, rest, argAt + promptRaw.length, "string", inField);
    const expr: Expr = { kind: "prompt", raw: promptRaw, loc: stepLoc, ...(tail.returns !== undefined ? { returns: tail.returns } : {}) };
    return buildStep(expr, { bodyKind: "string" }, tail.next, tail.rest);
  }

  // --- Case 2b: Bare ${name} or ${name.field} interpolation ref ---
  if (promptArg.startsWith("${")) {
    const closeIdx = promptArg.indexOf("}");
    if (closeIdx !== -1) {
      const refToken = promptArg.slice(0, closeIdx + 1);
      if (isJaiphInterpolationRef(refToken)) {
        const afterRef = promptArg.slice(closeIdx + 1);
        const argAt = promptArgOffset(cursor, at, promptArg, promptCol);
        const { returns, next, rest } = promptReturnsTail(cursor, at, afterRef, argAt + closeIdx + 1, "body", inField);
        const raw = `"${refToken}"`;
        const expr: Expr = { kind: "prompt", raw, loc: stepLoc, ...(returns !== undefined ? { returns } : {}) };
        return buildStep(expr, { bodyKind: "string" }, next, rest);
      }
    }
  }

  // --- Case 2c: Named-prompt invocation `prompt foo(args)` ---
  // A parenthesised call form invokes a module-level named prompt. The bare
  // `prompt foo` (no `()`) form below stays the identifier-as-body sugar.
  const call = parseCallRef(promptArg);
  if (call) {
    rejectTrailingContent(filePath, lineNo, "prompt", call.rest);
    const expr: Expr = {
      kind: "prompt",
      raw: "",
      loc: stepLoc,
      name: call.ref,
      ...(call.args ? { args: call.args } : {}),
    };
    return buildStep(expr, {}, cursor.next(at));
  }

  // --- Case 3: Bare identifier ---
  const identMatch = promptArg.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
  if (!identMatch) {
    const msg = captureName
      ? 'prompt body must be a quoted string, identifier, or triple-quoted block: const name = prompt "text" | prompt myVar | prompt """ ... """'
      : 'prompt body must be a quoted string, identifier, or triple-quoted block: prompt "text" | prompt myVar | prompt """ ... """';
    fail(filePath, msg, lineNo, promptCol);
  }
  const identifier = identMatch[1];
  const afterIdent = promptArg.slice(identifier.length);

  // A lone identifier is the `prompt myVar` sugar; anything else after it that
  // is not a `returns` clause means the body is unquoted prose, not an identifier.
  const afterIdentTrim = afterIdent.trim();
  if (afterIdentTrim !== "" && !/^returns\b/.test(afterIdentTrim)) {
    fail(filePath, 'prompt text must be a quoted string or """ block', lineNo, cursor.firstCol(at, identifier) || promptCol);
  }

  const argAt = promptArgOffset(cursor, at, promptArg, promptCol);
  const { returns, next, rest } = promptReturnsTail(cursor, at, afterIdent, argAt + identifier.length, "body", inField);

  // Store as "${identifier}" so the runtime interpolates the variable.
  const raw = `"\${${identifier}}"`;
  const expr: Expr = { kind: "prompt", raw, loc: stepLoc, ...(returns !== undefined ? { returns } : {}) };
  return buildStep(expr, { bodyKind: "identifier", bodyIdentifier: identifier }, next, rest);
}
