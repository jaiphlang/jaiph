import type {
  Arg,
  Def,
  Expr,
  StepDef,
  MatchPatternDef,
  MatchArmDef,
} from "../types";
import { encodeQuoted, type Trivia } from "../parser";
import {
  decodeTripleQuotedInner,
  emitCoalesce,
  emitCondOperand,
  emitComprehension,
  emitFold,
  emitComments,
  emitFencedScriptBodyLines,
  emitLiteralLines,
  emitRef,
  formatArgs,
  returnsClause,
  tn,
} from "./emit-shared";
import { emitScriptDecl, emitPromptDecl, renderTypeInline, renderDefParams } from "./emit-decls";

// Step / expression / test-block emitters. The declaration emitters in
// `emit.ts` call `emitSteps` for rule / workflow bodies; splitting the step
// tree out keeps each file under the analyzability line cap.

/** Bare-identifier form for `log <ident>` / `logerr <ident>` / `logwarn <ident>`. */
function emitLogLiteralRhs(message: string): string {
  // A quoted message is stored exactly as written, quotes included.
  if (message.startsWith('"')) return message;
  if (
    message.length >= 3 &&
    message[0] === "$" &&
    message[1] === "{" &&
    message[message.length - 1] === "}"
  ) {
    const inner = message.slice(2, -1);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(inner)) {
      return inner;
    }
  }
  return message;
}

/**
 * Append an exec step's `catch` / `recover` handler to the last line of its
 * call (a managed call or an inline script, whose closing line ends in `(args)`).
 */
function attachHandler(
  headLines: string[],
  step: Extract<StepDef, { type: "exec" }>,
  ci: string,
  pad: string,
  trivia: Trivia,
): string[] {
  const handler = step.recover ? { kw: "recover", h: step.recover } : step.catch ? { kw: "catch", h: step.catch } : null;
  if (!handler) return headLines;
  const out = headLines.slice(0, -1);
  const last = headLines[headLines.length - 1];
  const bindStr = `(${handler.h.bindings.failure})`;
  if ("single" in handler.h) {
    const text = emitStep(handler.h.single, pad, "", trivia).map((l) => l.trim()).join("\n");
    out.push(`${last} ${handler.kw} ${bindStr} ${text}`);
  } else {
    out.push(`${last} ${handler.kw} ${bindStr} {`);
    out.push(...emitSteps(handler.h.block, pad, ci + pad, trivia));
    out.push(`${ci}}`);
  }
  return out;
}

export function emitSteps(steps: StepDef[], pad: string, currentIndent: string, trivia: Trivia): string[] {
  const lines: string[] = [];
  for (const step of steps) {
    const stepLines = emitStep(step, pad, currentIndent, trivia);
    // A trailing `# …` comment is re-emitted after the step's first line,
    // normalised to two spaces before the `#`.
    const trailing = trivia.getNode(step)?.trailingComment;
    if (trailing && stepLines.length > 0) stepLines[0] = `${stepLines[0]}  ${trailing}`;
    lines.push(...stepLines);
  }
  return lines;
}

/**
 * A body stays fenced when it cannot be written as a one-liner: it spans lines,
 * contains `'`, or contains `${name}` (passes through in a fence, E_PARSE in a one-liner).
 */
function inlineScriptNeedsFence(body: string): boolean {
  return (
    body.includes("\n") ||
    body.includes("'") ||
    /\$\{[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?\}/.test(body)
  );
}

function emitInlineScriptLines(
  prefix: string,
  expr: Extract<Expr, { kind: "inline_script" }>,
  trivia: Trivia,
  closeIndent: string,
  bodyIndent: string,
): string[] {
  const { body, lang, args } = expr;
  const argsStr = formatArgs(args);
  const langTag = lang ?? "";
  if (tn(trivia, expr).scriptBodyKind === "fenced" || inlineScriptNeedsFence(body)) {
    const result = [`${prefix}${langTag}'''`];
    result.push(...emitFencedScriptBodyLines(body, bodyIndent));
    result.push(`${closeIndent}'''(${argsStr})`);
    return result;
  }
  return [`${prefix}${langTag}'${body}'(${argsStr})`];
}

/**
 * Render a `stdin` producer / pipeline stage on a single line: a `literal`
 * value (bare via trivia, otherwise `raw`), a `call` via `emitRef`, or a
 * single-line inline script as `'body'(args)`. Pipeline producers and
 * intermediate stages are always single-line (fenced inline scripts are only
 * allowed as the final stage, which emits through the normal body path).
 */
function emitStageInline(expr: Expr, trivia: Trivia): string {
  if (expr.kind === "literal") {
    const bare = tn(trivia, expr).bareSource;
    return bare ?? expr.raw;
  }
  if (expr.kind === "call") return emitRef(expr.callee, expr.args);
  if (expr.kind === "inline_script") return `${expr.lang ?? ""}'${expr.body}'(${formatArgs(expr.args)})`;
  return "";
}

function emitMatchPattern(p: MatchPatternDef): string {
  if (p.kind === "string_literal") return encodeQuoted(p.value);
  if (p.kind === "regex") return `/${p.source}/`;
  if (p.kind === "boolean") return String(p.value);
  if (p.kind === "alternation") return p.patterns.map(emitMatchPattern).join(" | ");
  return "_";
}

/** Source form of a match arm body, reconstructed from its typed classification. */
function emitMatchArmBody(body: MatchArmDef["body"]): string {
  if (body.kind === "fail") return `fail ${body.message}`;
  if (body.kind === "call") return emitRef(body.callee, body.args);
  if (body.kind === "var") return body.name;
  return body.raw;
}

export function emitMatchArm(arm: MatchArmDef, armIndent: string, bodyIndent: string): string[] {
  const patStr = emitMatchPattern(arm.pattern);
  const body = arm.body;
  // Use the parser's flag, not "contains a newline": a one-line `"""` body keeps
  // its source margin until the runtime dedents it, so writing it as `"…"` would
  // put that margin into the value.
  if (body.kind === "literal" && body.tripleQuoted) {
    const inner = decodeTripleQuotedInner(body.raw);
    const lines: string[] = [`${armIndent}${patStr} => """`];
    for (const bl of inner.split("\n")) {
      lines.push(bl);
    }
    lines.push(`${bodyIndent}"""`);
    return lines;
  }
  return [`${armIndent}${patStr} => ${emitMatchArmBody(body)}`];
}

/**
 * Emit an `Expr` as it would appear after a `=` / `send` / `return` / `log` etc.
 * Multi-line value forms (inline-script fenced bodies, triple-quoted literals,
 * match arm blocks, triple-quoted prompts) return additional lines via the
 * `tail` array so the caller can append them at the right indent level.
 */
function emitExprFirstLine(
  expr: Expr,
  trivia: Trivia,
  ci: string,
  pad: string,
): { head: string; tail: string[] } {
  const valueTrivia = tn(trivia, expr);
  if (expr.kind === "literal") {
    if (valueTrivia.tripleQuoted) {
      const inner = valueTrivia.rawBody ?? decodeTripleQuotedInner(expr.raw);
      const tail: string[] = [];
      for (const bl of inner.split("\n")) tail.push(bl);
      tail.push(`${ci}"""`);
      return { head: '"""', tail };
    }
    if (valueTrivia.bareSource) {
      return { head: valueTrivia.bareSource, tail: [] };
    }
    return { head: expr.raw, tail: [] };
  }
  if (expr.kind === "call") {
    const asyncMod = expr.async ? "async " : "";
    return { head: `${asyncMod}${emitRef(expr.callee, expr.args, ci, ci + pad)}`, tail: [] };
  }
  if (expr.kind === "inline_script") {
    const langTag = expr.lang ?? "";
    if (valueTrivia.scriptBodyKind === "fenced" || inlineScriptNeedsFence(expr.body)) {
      const bodyIndent = `${ci}${pad}`;
      const tail = emitFencedScriptBodyLines(expr.body, bodyIndent);
      tail.push(`${ci}'''(${formatArgs(expr.args)})`);
      return { head: `${langTag}'''`, tail };
    }
    return { head: `${langTag}'${expr.body}'(${formatArgs(expr.args)})`, tail: [] };
  }
  if (expr.kind === "prompt") {
    const asyncMod = expr.async ? "async " : "";
    if (expr.name !== undefined) {
      return { head: `${asyncMod}prompt ${expr.name}(${formatArgs(expr.args)})`, tail: [] };
    }
    const returns = returnsClause(expr);
    if (valueTrivia.bodyKind === "identifier" && valueTrivia.bodyIdentifier) {
      return { head: `${asyncMod}prompt ${valueTrivia.bodyIdentifier}${returns}`, tail: [] };
    }
    if (valueTrivia.bodyKind === "triple_quoted") {
      const inner = decodeTripleQuotedInner(expr.raw);
      const tail = emitFencedScriptBodyLines(inner, `${ci}${pad}`);
      tail.push(`${ci}"""`);
      if (expr.returns || expr.returnsRef) {
        tail.push(`${ci}${returnsClause(expr, "")}`);
      }
      return { head: `${asyncMod}prompt """`, tail };
    }
    return { head: `${asyncMod}prompt ${expr.raw}${returns}`, tail: [] };
  }
  if (expr.kind === "match") {
    const tail: string[] = [];
    for (const arm of expr.match.arms) {
      tail.push(...emitMatchArm(arm, `${ci}${pad}`, ci));
    }
    tail.push(`${ci}}`);
    return { head: `match ${matchSubject(expr.match)} {`, tail };
  }
  if (expr.kind === "shell") {
    return { head: expr.command, tail: [] };
  }
  if (expr.kind === "record_lit" || expr.kind === "array_lit") {
    return emitLiteralLines(expr, (e, ci2, pad2) => emitExprFirstLine(e, trivia, ci2, pad2), ci, pad);
  }
  if (expr.kind === "coalesce") {
    return { head: emitCoalesce(expr.coalesce), tail: [] };
  }
  if (expr.kind === "comprehension") {
    return { head: emitComprehension(expr, (e) => emitExprFirstLine(e, trivia, ci, pad).head), tail: [] };
  }
  if (expr.kind === "fold") return emitFold(expr, renderTypeInline, (body) => emitSteps(body, pad, ci + pad, trivia), ci);
  // bare_ref
  return { head: expr.ref.value, tail: [] };
}

/** A match subject, including an optional `?? default` coalesce. */
function matchSubject(m: { subject: string; coalesce?: import("../types").Coalesce }): string {
  return m.coalesce ? emitCoalesce(m.coalesce) : m.subject;
}

/** Render the `<subject> <op> <operand>` head shared by `if` and `else if`. */
function ifHead(step: Extract<StepDef, { type: "if" }>): string {
  const subject = step.coalesce ? emitCoalesce(step.coalesce) : step.subject;
  return `${subject} ${step.operator} ${emitCondOperand(step.operand)}`;
}

function emitStep(step: StepDef, pad: string, currentIndent: string, trivia: Trivia): string[] {
  const lines: string[] = [];
  const ci = currentIndent;

  if (step.type === "trivia") {
    if (step.kind === "blank_line") {
      lines.push("");
    } else {
      lines.push(`${ci}${step.text ?? ""}`);
    }
    return lines;
  }

  if (step.type === "say") {
    const message = step.message;
    if (step.level === "fail") {
      // fail always takes a literal message; preserve triple-quoted form when present.
      const msgTrivia = tn(trivia, message);
      if (message.kind === "literal" && msgTrivia.tripleQuoted) {
        const inner = msgTrivia.rawBody ?? decodeTripleQuotedInner(message.raw);
        lines.push(`${ci}fail """`);
        for (const bl of inner.split("\n")) lines.push(bl);
        lines.push(`${ci}"""`);
      } else if (message.kind === "literal") {
        lines.push(`${ci}fail ${message.raw}`);
      } else {
        const { head, tail } = emitExprFirstLine(message, trivia, ci, pad);
        lines.push(`${ci}fail ${head}`);
        lines.push(...tail);
      }
      return lines;
    }
    const verb = step.level;
    if (message.kind === "inline_script") {
      lines.push(
        ...emitInlineScriptLines(`${ci}${verb} `, message, trivia, ci, `${ci}${pad}`),
      );
      return lines;
    }
    if (message.kind === "literal") {
      const msgTrivia = tn(trivia, message);
      if (msgTrivia.tripleQuoted) {
        const inner = msgTrivia.rawBody ?? decodeTripleQuotedInner(message.raw);
        lines.push(`${ci}${verb} """`);
        for (const bl of inner.split("\n")) lines.push(bl);
        lines.push(`${ci}"""`);
      } else {
        lines.push(`${ci}${verb} ${emitLogLiteralRhs(message.raw)}`);
      }
      return lines;
    }
    // Fallback for any other Expr kind (shouldn't occur per validator).
    const { head, tail } = emitExprFirstLine(message, trivia, ci, pad);
    lines.push(`${ci}${verb} ${head}`);
    lines.push(...tail);
    return lines;
  }

  if (step.type === "shell" as never) {
    // Defensive: should never appear in the new AST (shell is an exec body kind).
    return lines;
  }

  if (step.type === "exec") {
    const body = step.body;
    if (body.kind === "shell") {
      if (step.captureName) {
        lines.push(`${ci}${step.captureName} = ${body.command}`);
      } else {
        lines.push(`${ci}${body.command}`);
      }
      return lines;
    }
    const capture = step.captureName ? `const ${step.captureName} = ` : "";
    // `stdin <producer> -> [stage -> ...]` sits before the call target as a
    // connect / pipeline clause. The producer is a `literal` (string / `${…}`
    // ref), a `call`, or an inline script; each intermediate stage renders as
    // `<stage> -> ` between the producer and the final target.
    const stagesPrefix = (step.stages ?? []).map((s) => `${emitStageInline(s, trivia)} -> `).join("");
    const stdinPrefix = step.stdin
      ? `stdin ${emitStageInline(step.stdin, trivia)} -> ${stagesPrefix}`
      : "";
    if (body.kind === "call") {
      const ref = emitRef(body.callee, body.args, ci, ci + pad);
      const asyncPrefix = body.async ? "async " : "";
      const head = stdinPrefix ? `${stdinPrefix}${ref}` : `${asyncPrefix}${ref}`;
      lines.push(...attachHandler([`${ci}${capture}${head}`], step, ci, pad, trivia));
      return lines;
    }
    if (body.kind === "inline_script") {
      const inlineLines = emitInlineScriptLines(
        `${ci}${capture}${stdinPrefix}`, body, trivia, ci, `${ci}${pad}`,
      );
      lines.push(...attachHandler(inlineLines, step, ci, pad, trivia));
      return lines;
    }
    if (body.kind === "prompt") {
      if (body.name !== undefined) {
        lines.push(`${ci}${capture}prompt ${body.name}(${formatArgs(body.args)})`);
        return lines;
      }
      const bodyTrivia = tn(trivia, body);
      const returns = returnsClause(body);
      if (bodyTrivia.bodyKind === "identifier" && bodyTrivia.bodyIdentifier) {
        lines.push(`${ci}${capture}prompt ${bodyTrivia.bodyIdentifier}${returns}`);
      } else if (bodyTrivia.bodyKind === "triple_quoted") {
        const inner = decodeTripleQuotedInner(body.raw);
        lines.push(`${ci}${capture}prompt """`);
        lines.push(...emitFencedScriptBodyLines(inner, `${ci}${pad}`));
        lines.push(`${ci}"""`);
        if (body.returns || body.returnsRef) lines.push(`${ci}${returnsClause(body, "")}`);
      } else {
        lines.push(`${ci}${capture}prompt ${body.raw}${returns}`);
      }
      return lines;
    }
    if (body.kind === "match") {
      lines.push(`${ci}${capture}match ${matchSubject(body.match)} {`);
      for (const arm of body.match.arms) {
        lines.push(...emitMatchArm(arm, `${ci}${pad}`, ci));
      }
      lines.push(`${ci}}`);
      return lines;
    }
    // bare_ref / literal — not valid as exec body, but handle defensively.
    const { head, tail } = emitExprFirstLine(body, trivia, ci, pad);
    lines.push(`${ci}${capture}${head}`);
    lines.push(...tail);
    return lines;
  }

  if (step.type === "const") {
    const { head, tail } = emitExprFirstLine(step.value, trivia, ci, pad);
    const annotation = step.annotation ? `: ${renderTypeInline(step.annotation)}` : "";
    lines.push(`${ci}const ${step.name}${annotation} = ${head}`);
    lines.push(...tail);
    return lines;
  }

  if (step.type === "return") {
    const { head, tail } = emitExprFirstLine(step.value, trivia, ci, pad);
    lines.push(`${ci}return ${head}`);
    lines.push(...tail);
    return lines;
  }

  if (step.type === "send") {
    const { head, tail } = emitExprFirstLine(step.value, trivia, ci, pad);
    if (tail.length === 0) {
      lines.push(`${ci}send ${head} -> ${step.channel}`);
    } else {
      lines.push(`${ci}send ${head}`);
      const last = tail[tail.length - 1]!;
      tail[tail.length - 1] = `${last} -> ${step.channel}`;
      lines.push(...tail);
    }
    return lines;
  }

  if (step.type === "if") {
    // Emit an `if` and any `else if` / `else` arms. A single-`if` `elseBody` is
    // the desugared shape of an `else if` arm, so collapse it back to `} else if`
    // rather than a nested `} else { if … }` block (round-trips author sugar).
    lines.push(`${ci}if ${ifHead(step)} {`);
    lines.push(...emitSteps(step.body, pad, ci + pad, trivia));
    let cur = step;
    while (cur.elseBody && cur.elseBody.length === 1 && cur.elseBody[0].type === "if") {
      const arm = cur.elseBody[0];
      lines.push(`${ci}} else if ${ifHead(arm)} {`);
      lines.push(...emitSteps(arm.body, pad, ci + pad, trivia));
      cur = arm;
    }
    if (cur.elseBody) {
      lines.push(`${ci}} else {`);
      lines.push(...emitSteps(cur.elseBody, pad, ci + pad, trivia));
    }
    lines.push(`${ci}}`);
    return lines;
  }

  if (step.type === "for_each") {
    const forSource = step.coalesce ? emitCoalesce(step.coalesce) : step.sourceVar;
    lines.push(`${ci}for ${step.iterVar} in ${forSource} {`);
    lines.push(...emitSteps(step.body, pad, ci + pad, trivia));
    lines.push(`${ci}}`);
    return lines;
  }

  if (step.type === "local_decl") {
    const decl = step.decl;
    if (decl.kind === "script") return emitScriptDecl(decl.script, ci, pad, false, trivia);
    if (decl.kind === "prompt") return emitPromptDecl(decl.prompt, ci, pad, false, trivia);
    return emitLocalDef(decl.def, pad, ci, trivia);
  }

  return lines;
}

/** Emit a nested `def name(params) { … }` at the given indent (no config / export). */
function emitLocalDef(def: Def, pad: string, ci: string, trivia: Trivia): string[] {
  const lines: string[] = [];
  for (const c of emitComments(def.comments)) lines.push(`${ci}${c}`);
  const ret = def.returnType !== undefined ? `: ${renderTypeInline(def.returnType)}` : "";
  lines.push(`${ci}def ${def.name}(${renderDefParams(def)})${ret} {`);
  lines.push(...emitSteps(def.steps, pad, ci + pad, trivia));
  lines.push(`${ci}}`);
  return lines;
}
