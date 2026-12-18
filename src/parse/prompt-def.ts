import type { CoalesceDefault, PromptDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { createTrivia, type Trivia } from "./trivia";
import { fail } from "./core";
import { closingParen, parseParamList } from "./param-list";
import { parsePromptStep } from "./prompt";
import { declHead, isPunct, type BodyCursor } from "./body-cursor";
import { declClauseAndEquals } from "./env-clause";

/**
 * Parse a module-level named prompt definition:
 *
 *   [export] prompt name(params) [use KEY … | env { … }] = "single line"
 *   [export] prompt name(params) [use KEY … | env { … }] = """
 *     multi
 *     line
 *   """
 *   returns { ... }
 *
 * The RHS uses the same body forms as a `prompt` step (double-quoted single
 * line or `"""…"""`), reusing `parsePromptStep`. The identifier-as-body form is
 * a step-only sugar and is rejected here — a definition RHS must be a string or
 * triple-quoted block. The optional `use` / `env { }` clause shares the grammar
 * and reserved-key rules with the clause on scripts (`env-clause.ts`).
 */
export function parsePromptDefBlock(
  cursor: BodyCursor,
  at: number,
  pendingComments: string[],
  trivia: Trivia = createTrivia(),
): { promptDef: PromptDef; next: number; exported: boolean } {
  const filePath = cursor.filePath;
  const lineNo = cursor.lineNo(at);
  const raw = cursor.text(at);
  const toks = cursor.lineTokensOf(at);

  // [export] prompt name (params) [use KEY …] = rhs. The parameter list runs
  // to the first `)` on the line.
  const head = declHead(toks, "prompt");
  const openIdx = head?.name.kind === "ident" && isPunct(toks[head.at + 2], "(") ? head.at + 2 : -1;
  const closeIdx = openIdx === -1 ? -1 : closingParen(toks, openIdx);
  const close = closeIdx === -1 ? -1 : toks[closeIdx]!.col - 1;
  const eq = close === -1 ? null : declClauseAndEquals(cursor, at, close + 1);
  if (!head || !eq) {
    if (openIdx !== -1) {
      fail(
        filePath,
        'named prompt definitions require = after the parameter list: prompt name(params) = "..."',
        lineNo,
      );
    }
    fail(
      filePath,
      'invalid named prompt definition: prompt name(params) [use KEY ...] = "..." or """..."""',
      lineNo,
    );
  }

  const isExported = head.at === 1;
  const promptName = head.name.text;
  // A bare typed prompt parameter (`r: Review`) stays E_PARSE — prompt bodies are
  // text (typed-records 7/11) — but a defaulted parameter (`name: string = "x"`,
  // parameter defaults) may carry a type, since a default needs one to be checked.
  const paramTypes: Record<string, TypeExpr> = {};
  const paramDefaults: Record<string, CoalesceDefault> = {};
  const decls = parseParamList(filePath, raw, toks.slice(openIdx + 1, closeIdx), lineNo, {
    types: "prompt parameters are text",
    defaults: true,
    lenientNames: true,
  });
  for (const p of decls) {
    if (p.type !== undefined) paramTypes[p.name] = p.type;
    if (p.default !== undefined) paramDefaults[p.name] = p.default;
  }
  const params = decls.map((p) => p.name);
  // A multi-line `env { … }` block moves the `=` and body to its closing line.
  const rhs = cursor.text(eq.at).slice(eq.afterEq).trim();

  if (!rhs.startsWith('"')) {
    fail(
      filePath,
      `named prompt bodies must be a double-quoted string or triple-quoted block: prompt ${promptName}(...) = "..." or """..."""`,
      lineNo,
    );
  }

  // Reuse the prompt-step body parser: the RHS after `=` is exactly a prompt
  // step body (string or triple-quoted), with optional `returns`.
  const promptCol = eq.afterEq + 1;
  const result = parsePromptStep(cursor, eq.at, rhs, promptCol, undefined, trivia);
  const step = result.step;
  if (step.type !== "exec" || step.body.kind !== "prompt") {
    fail(filePath, "internal: named prompt body parse error", lineNo);
  }
  const body = step.body;
  if (body.kind !== "prompt") {
    fail(filePath, "internal: named prompt body parse error", lineNo);
  }

  const promptDef: PromptDef = {
    name: promptName,
    params,
    ...(Object.keys(paramTypes).length > 0 ? { paramTypes } : {}),
    ...(Object.keys(paramDefaults).length > 0 ? { paramDefaults } : {}),
    comments: pendingComments,
    raw: body.raw,
    ...(body.returns !== undefined ? { returns: body.returns } : {}),
    ...(eq.use ? { use: eq.use } : {}),
    ...(eq.env ? { env: eq.env } : {}),
    loc: { line: lineNo, col: 1 },
  };

  // Carry the body's surface form (bodyKind / rawBody) onto the def node so the
  // formatter round-trips the RHS.
  const bodyTrivia = trivia.getNode(body) ?? trivia.getNode(step);
  if (bodyTrivia) {
    trivia.setNode(promptDef, {
      ...(bodyTrivia.bodyKind ? { bodyKind: bodyTrivia.bodyKind } : {}),
      ...(bodyTrivia.rawBody !== undefined ? { rawBody: bodyTrivia.rawBody } : {}),
    });
  }

  return { promptDef, next: result.next, exported: isExported };
}
