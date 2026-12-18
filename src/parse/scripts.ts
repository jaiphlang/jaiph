import type { ScriptDef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { createTrivia, type Trivia } from "./trivia";
import type { Token } from "./lexer";
import { fail } from "./core";
import { rejectRemovedOnelineBacktick, rejectRemovedScriptFence, rejectTagWithShebang, SCRIPT_FENCE } from "./fence";
import { BLOCK_OPENER, declHead, isPunct, keyOf, type BodyCursor } from "./body-cursor";
import { readFencedScript } from "./triple-quote";
import { lineContentOffset, parseReturnsAt } from "./returns-clause";
import { declClauseAndEquals } from "./env-clause";

/** Re-exported for the public parser entry (match-arm inline-script check in validate). */
/** Re-exported for the public parser entry (validator, emitter, and runtime share it). */
export { parseCallRef, parseNestedCallArg, type NestedCallArg } from "./call-args";

/**
 * Convert an interpreter tag (`python3'…'`) to a shebang line.
 * Any tag is valid — no hardcoded allowlist.
 */
export function langToShebang(lang: string): string {
  return `#!/usr/bin/env ${lang}`;
}

/** Shebang for an optional interpreter tag; `undefined` means the bash default. */
export function shebangForLang(lang: string | undefined): string | undefined {
  return lang ? langToShebang(lang) : undefined;
}

/**
 * Validate that a script body does not contain Jaiph `${identifier}` interpolation.
 * Scripts use shell `$1`, `$2` positional arguments only.
 *
 * Rejects simple `${identifier}` and `${identifier.field}` (Jaiph interpolation).
 * Allows bash parameter expansion: `${var:-default}`, `${#var}`, `${var%%pat}`, etc.
 */
export function validateScriptBodyNoInterpolation(
  body: string,
  filePath: string,
  lineNo: number,
  col: number,
): void {
  const name = findJaiphInterpolation(body);
  if (name !== null) {
    fail(filePath, jaiphInterpolationInScriptMessage(name), lineNo, col);
  }
}

/**
 * First Jaiph-style `${identifier}` / `${identifier.field}` in a one-line script
 * body, or null. Bash forms (`${var:-…}`, `${#var}`, `${var%%…}`) do not match.
 */
export function findJaiphInterpolation(body: string): string | null {
  const m = /\$\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\}/.exec(body);
  return m ? m[1] : null;
}

export function jaiphInterpolationInScriptMessage(name: string): string {
  return `script bodies cannot contain Jaiph interpolation (\${${name}}); use $1, $2 positional arguments instead`;
}

function failScriptHeader(filePath: string, toks: Token[], lineNo: number): never {
  const head = declHead(toks, "script");
  const name = keyOf(head?.name);
  if (!head || name === undefined) {
    fail(filePath, "invalid script declaration", lineNo);
  }
  const next = head.name.kind === "ident" ? toks[head.at + 2] : undefined;
  if (isPunct(next, "{")) {
    fail(
      filePath,
      `brace-style script bodies are no longer supported; use: script name = '...' or script name = ${SCRIPT_FENCE}...${SCRIPT_FENCE}`,
      lineNo,
    );
  }
  if (isPunct(next, "(")) {
    fail(filePath, `definitions must not use parentheses: script ${name} = '...'`, lineNo);
  }
  fail(filePath, `script definitions require = after the name: script ${name} = '...'`, lineNo);
}

/**
 * An optional `returns T` line at `at` (the line after a script body): the
 * parsed clause and the position after it, or no clause and `at` when absent.
 */
function nextLineReturns(
  cursor: BodyCursor,
  at: number,
): { ret: { returns?: TypeExpr }; next: number } {
  const line = cursor.atEnd(at) ? "" : cursor.text(at).trim();
  if (!/^returns\b/.test(line)) return { ret: {}, next: at };
  const { returns, next } = parseReturnsAt(cursor, lineContentOffset(cursor, at));
  return { ret: { returns }, next };
}

/**
 * `[export] script name [use KEY … | env { … }] = <body>` on line `startIndex` (module
 * level, or nested in a def body). The body is one `'…'` script token or a
 * `'''` block, either with an optional interpreter tag (`python3'…'`).
 */
export function parseScriptBlock(
  cursor: BodyCursor,
  at: number,
  pendingComments: string[],
  trivia: Trivia = createTrivia(),
): { scriptDef: ScriptDef; next: number; exported: boolean } {
  const filePath = cursor.filePath;
  const lineNo = cursor.lineNo(at);
  const headToks = cursor.lineTokensOf(at);

  const head = declHead(headToks, "script");
  const nameEnd = head ? head.name.col - 1 + head.name.text.length : 0;
  if (head && (head.name.text === "use" || head.name.text === "env")) {
    fail(filePath, `"${head.name.text}" is reserved and cannot be a script name`, lineNo);
  }
  const clause = head?.name.kind === "ident" ? declClauseAndEquals(cursor, at, nameEnd) : null;
  if (!head || !clause) {
    failScriptHeader(filePath, headToks, lineNo);
  }

  const isExported = head.at === 1;
  const scriptName = head.name.text;
  // A multi-line `env { … }` block moves the `=` and body to its closing line.
  const bodyAt = clause.at;
  const raw = cursor.text(bodyAt);
  const toks = cursor.lineTokensOf(bodyAt);
  const eq = clause;
  const afterEq = raw.slice(eq.afterEq);
  const rhs = afterEq.trim();
  const rhsStart = eq.afterEq + afterEq.length - afterEq.trimStart().length;
  const value = toks.filter((t) => t.col - 1 >= rhsStart);
  const first = value[0]?.col === rhsStart + 1 ? value[0] : undefined;

  rejectRemovedScriptFence(filePath, rhs, lineNo);
  rejectRemovedOnelineBacktick(filePath, rhs, lineNo);

  type Returns = { returns?: TypeExpr };
  const make = (
    body: string,
    lang: string | undefined,
    kind: "fenced" | "oneline",
    ret: Returns,
  ): ScriptDef => {
    rejectTagWithShebang(filePath, lang, body, lineNo);
    const scriptDef: ScriptDef = {
      name: scriptName,
      comments: pendingComments,
      body,
      ...(lang ? { lang } : {}),
      ...(clause.use ? { use: clause.use } : {}),
      ...(clause.env ? { env: clause.env } : {}),
      ...(ret.returns !== undefined ? { returns: ret.returns } : {}),
      loc: { line: lineNo, col: 1 },
    };
    trivia.setNode(scriptDef, { scriptBodyKind: kind });
    return scriptDef;
  };

  // Case 1: Fenced block — opening ''' (after an optional tag) ends the line.
  // A `returns` clause goes on the line AFTER the closing ''' (as named prompts
  // place it after """), never on the closing-fence line itself.
  const opener = first?.kind === "other" ? BLOCK_OPENER.exec(first.text) : null;
  if (opener && first!.text.endsWith(SCRIPT_FENCE)) {
    const lang = opener[1];
    const { body, next, afterClose } = readFencedScript(cursor, bodyAt, rhs.slice(lang?.length ?? 0));
    if (afterClose.trim()) {
      if (/^returns\b/.test(afterClose.trim())) {
        fail(filePath, "returns goes on the line after the closing ''' fence", lineNo);
      }
      fail(filePath, `unexpected content after closing fence: '${afterClose.trim()}'`, lineNo);
    }
    const after = nextLineReturns(cursor, next);
    return { scriptDef: make(body, lang, "fenced", after.ret), next: after.next, exported: isExported };
  }

  // Case 2: One-line single-quote script body, with an optional `returns`
  // clause on the same line after the closing quote or on the next line (as
  // after a ''' block).
  if (first?.kind === "script_oneline") {
    const quote = first.text.indexOf("'");
    const body = first.text.slice(quote + 1, -1);
    const trailing = raw.slice(first.col - 1 + first.text.length).trim();
    let ret: Returns = {};
    let consumeEnd = cursor.next(bodyAt);
    const onNextLine = !trailing;
    if (!trailing) {
      const after = nextLineReturns(cursor, consumeEnd);
      ret = after.ret;
      consumeEnd = after.next;
    } else {
      if (!/^returns\b/.test(trailing)) {
        fail(filePath, `unexpected content after script body: '${trailing}'`, lineNo);
      }
      const after = parseReturnsAt(cursor, first.offset + first.text.length + raw.slice(first.col - 1 + first.text.length).indexOf("returns"));
      ret = { returns: after.returns };
      consumeEnd = after.next;
    }
    validateScriptBodyNoInterpolation(body, filePath, lineNo, 1);
    const lang = quote > 0 ? first.text.slice(0, quote) : undefined;
    const scriptDef = make(body, lang, "oneline", ret);
    if (onNextLine && consumeEnd !== cursor.next(bodyAt)) trivia.setNode(scriptDef, { returnsOnNextLine: true });
    return { scriptDef, next: consumeEnd, exported: isExported };
  }
  if (first?.kind === "other" && /^(?:[A-Za-z_][A-Za-z0-9_.-]*)?'$/.test(first.text)) {
    fail(filePath, "unterminated one-line script — missing closing '", lineNo, 1);
  }

  // Rejected: double-quoted string body
  if (rhs.startsWith('"')) {
    fail(
      filePath,
      `script bodies use single quotes: script ${scriptName} = '...'`,
      lineNo,
    );
  }

  const spacedTag = /^([A-Za-z_][A-Za-z0-9_.-]*)\s+'/.exec(rhs);
  if (spacedTag) {
    fail(
      filePath,
      `interpreter tag must touch the opening quote: script ${scriptName} = ${spacedTag[1]}'...' (no space)`,
      lineNo,
    );
  }

  // Rejected: bare identifier body
  if (first?.kind === "ident" && value.length === 1) {
    fail(
      filePath,
      `script bodies must be a one-liner or fenced block: script ${scriptName} = '...' or script ${scriptName} = ${SCRIPT_FENCE}...${SCRIPT_FENCE}`,
      lineNo,
    );
  }

  fail(
    filePath,
    `script body must be a one-liner or fenced block: script ${scriptName} = '...' or script ${scriptName} = ${SCRIPT_FENCE}...${SCRIPT_FENCE}`,
    lineNo,
  );
}
