// Steps inside a `test "…" { … }` block that assert and call: `expect_*`,
// test-scope `const`, and `ref(args)` runs. Each reads the step's physical-line
// tokens (`BodyCursor.lineTokensOf`); the mock steps live in `tests.ts`.

import type { TestStepDef } from "../types";
import type { Token } from "./lexer";
import { decodeQuotedInner, fail, isBareDottedIdentifier, rejectRemovedEscapes } from "./core";
import { coalesceFromText, parseCallRefMultiline } from "./call-args";
import { adjacent, isPunct, type BodyCursor } from "./body-cursor";
import { dedentTripleQuotedBody, readTripleQuoteBlock } from "./triple-quote";

/** One test-block line: its tokens, text, and position. */
export type TestLine = {
  filePath: string;
  cursor: BodyCursor;
  /** Position of the step's line. */
  at: number;
  raw: string;
  toks: Token[];
  /** 1-based line number. */
  lineNo: number;
  /** Column of the first token. */
  col: number;
};

export type TestStepResult = { step: TestStepDef; next: number };

/** Decode the inner text of a test-DSL `"…"` string: `\"` is the only escape. */
export function decodeTestString(filePath: string, inner: string, lineNo: number, col: number): string {
  rejectRemovedEscapes(filePath, inner, "test", lineNo, col);
  return decodeQuotedInner(inner);
}

/** True when `tok` is the identifier `text`. */
export function isWord(tok: Token | undefined, text: string): boolean {
  return tok?.kind === "ident" && tok.text === text;
}

/** True when token `i` is followed, after whitespace, by another token. */
export function spacedBeforeNext(toks: Token[], i: number): boolean {
  const next = toks[i + 1];
  return next !== undefined && !adjacent(toks[i]!, next);
}

/** `name` or `alias.name` written without spaces at token `i`: its text and the index after it. */
export function refAt(toks: Token[], i: number): { ref: string; next: number } | null {
  const a = toks[i];
  if (a?.kind !== "ident") return null;
  const [dot, b] = [toks[i + 1], toks[i + 2]];
  if (isPunct(dot, ".") && b?.kind === "ident" && adjacent(a, dot!) && adjacent(dot!, b)) {
    return { ref: `${a.text}.${b.text}`, next: i + 3 };
  }
  return { ref: a.text, next: i + 1 };
}

/**
 * `ref(args)` at token `i`, parsed like a call in a def body (record / array
 * literals, quoted text keeping `(` `)` `,`, arguments over several lines),
 * then nothing or ` allow_failure` after the closing `)`. Null when the text at
 * `i` is not a call or other text follows it.
 */
function callAt(t: TestLine, i: number): { step: Omit<RunStep, "loc">; next: number } | null {
  const head = t.toks[i];
  if (!head || !refAt(t.toks, i)) return null;
  const call = parseCallRefMultiline(t.cursor, t.at, t.raw.slice(head.col - 1));
  if (!call) return null;
  for (const a of call.args ?? []) {
    if (a.kind === "literal" && a.raw.startsWith('"')) rejectRemovedEscapes(t.filePath, a.raw.slice(1, -1), "test", t.lineNo, t.col);
  }
  const tail = call.rest.trim();
  const allowFailure = tail === "allow_failure" && /^\s/.test(call.rest);
  if (tail && !allowFailure) return null;
  return {
    step: {
      type: "test_run_def",
      defRef: call.ref,
      ...(call.args ? { args: call.args } : {}),
      ...(allowFailure ? { allowFailure } : {}),
    },
    next: call.next,
  };
}

type RunStep = Extract<TestStepDef, { type: "test_run_def" }>;

/** `expect_contain` / `expect_not_contain` / `expect_equal <var> "<text>" | <ident>`. */
export function parseExpect(t: TestLine): TestStepResult | null {
  const [kw, variable, value] = t.toks;
  const type = kw?.kind === "ident" && Object.prototype.hasOwnProperty.call(EXPECT, kw.text) ? EXPECT[kw.text] : undefined;
  if (
    !type ||
    t.toks.length !== 3 ||
    variable!.kind !== "ident" ||
    adjacent(kw!, variable!) ||
    adjacent(variable!, value!) ||
    (value!.kind !== "string" && value!.kind !== "ident")
  ) {
    return null;
  }
  const loc = { line: t.lineNo, col: t.col };
  const literal = value!.kind === "string" ? decodeTestString(t.filePath, value!.text.slice(1, -1), t.lineNo, t.col) : "";
  const byVar = value!.kind === "ident" ? value!.text : undefined;
  const step: TestStepDef =
    type === "test_expect_equal"
      ? { type, variable: variable!.text, expected: literal, ...(byVar ? { expectedVar: byVar } : {}), loc }
      : { type, variable: variable!.text, substring: literal, ...(byVar ? { substringVar: byVar } : {}), loc };
  return { step, next: t.cursor.next(t.at) };
}

const EXPECT: Record<string, "test_expect_contain" | "test_expect_not_contain" | "test_expect_equal"> = {
  expect_contain: "test_expect_contain",
  expect_not_contain: "test_expect_not_contain",
  expect_equal: "test_expect_equal",
};

/**
 * Test-scope `const`: `const NAME = """…"""`, `const NAME = "literal"`,
 * `const capture = ref(args) [allow_failure]`, or a field read
 * `const NAME = capture.path [?? default]`.
 */
export function parseTestConst(t: TestLine): TestStepResult | null {
  const [kw, name, eq, value] = t.toks;
  if (!isWord(kw, "const") || name?.kind !== "ident" || adjacent(kw!, name) || !isPunct(eq, "=")) return null;
  const loc = { line: t.lineNo, col: t.col };
  if (t.toks.length === 4 && value!.kind === "other" && value!.text === '"""') {
    const { body, next, closeLine, afterClose } = readTripleQuoteBlock(t.cursor, t.at, '"""');
    if (afterClose.trim()) {
      fail(t.filePath, `unexpected content after closing """: '${afterClose.trim()}'`, closeLine, t.col);
    }
    return { step: { type: "test_const", name: name.text, value: dedentTripleQuotedBody(body), loc }, next };
  }
  if (t.toks.length === 4 && value!.kind === "string") {
    const text = decodeTestString(t.filePath, value!.text.slice(1, -1), t.lineNo, t.col);
    return { step: { type: "test_const", name: name.text, value: text, loc }, next: t.cursor.next(t.at) };
  }
  const call = callAt(t, 3);
  if (call) return { step: { ...call.step, captureName: name.text, loc }, next: call.next };
  if (!value) return null;
  // `const deep = out.tiers.deep` / `const n = r.count ?? 0`: a field read, as in a def body.
  const rhs = t.raw.slice(value.col - 1).trim();
  const coalesce = coalesceFromText(rhs, t.filePath, t.lineNo, value.col);
  if (coalesce) return { step: { type: "test_read", name: name.text, value: { kind: "coalesce", coalesce }, loc }, next: t.cursor.next(t.at) };
  if (isBareDottedIdentifier(rhs)) {
    return { step: { type: "test_read", name: name.text, value: { kind: "literal", raw: `"\${${rhs}}"` }, loc }, next: t.cursor.next(t.at) };
  }
  return null;
}

/** `ref(args) [allow_failure]` with no capture. */
export function parseTestRun(t: TestLine): TestStepResult | null {
  const call = callAt(t, 0);
  return call ? { step: { ...call.step, loc: { line: t.lineNo, col: t.col } }, next: call.next } : null;
}
