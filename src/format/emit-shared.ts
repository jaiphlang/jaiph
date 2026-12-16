import type { NodeTrivia, Trivia } from "../parser";
import type { TypeExpr } from "../prompt-schema";
import type { Arg, Coalesce, CoalesceDefault, CondCall, CondOperand, Condition, Expr, StepDef, TypeRef } from "../types";

// Small formatter helpers shared by the module/declaration emitter (`emit.ts`)
// and the step/expression emitter (`emit-steps.ts`). Kept in a dependency-free
// leaf so those two files can share them without an import cycle.

export function tn(trivia: Trivia, node: object): NodeTrivia {
  return trivia.getNode(node) ?? {};
}

export function emitComments(comments: string[]): string[] {
  return comments.map((c) => (c.startsWith("#") ? c : `# ${c}`));
}

export function emitCommentBlock(comments: string[]): string {
  return emitComments(comments).join("\n");
}

/**
 * Format a call's argument list. A multi-line literal (from a `"""` argument)
 * is written back as a `"""` block opening on the call line — writing it as a
 * single-line `"…"` would put a raw newline inside a one-line string. Body
 * lines get `bodyIndent`; the closing `"""` gets `closeIndent`.
 */
export function formatArgs(args: Arg[] | undefined, closeIndent = "", bodyIndent = closeIndent): string {
  if (!args || args.length === 0) return "";
  return args
    .map((a) => {
      if (a.kind === "var") return a.name;
      if (a.kind === "record_lit") return emitDataLiteralInline(a.value);
      if (a.kind === "coalesce") return emitCoalesce(a.coalesce);
      if (a.raw.startsWith('"') && a.raw.includes("\n")) {
        const body = decodeTripleQuotedInner(a.raw)
          .split("\n")
          .map((l) => (l ? `${bodyIndent}${l}` : ""));
        return ['"""', ...body, `${closeIndent}"""`].join("\n");
      }
      return a.raw;
    })
    .join(", ");
}

// Width at which a record / array literal is broken one field per line. Matches
// the record-type rule in `emit-decls.ts`.
const LITERAL_WIDTH = 80;

/**
 * One-line rendering of a data-only record / array literal (a call argument or
 * `send` payload). Field values are literals or nested literals, so no multi-line
 * form is needed.
 */
export function emitDataLiteralInline(expr: Expr): string {
  if (expr.kind === "record_lit") {
    if (expr.fields.length === 0) return "{}";
    return `{ ${expr.fields.map((f) => `${f.name}: ${emitDataValueInline(f.value)}`).join(", ")} }`;
  }
  if (expr.kind === "array_lit") {
    return `[${expr.elements.map((e) => emitDataValueInline(e)).join(", ")}]`;
  }
  if (expr.kind === "comprehension") return emitComprehension(expr, emitDataValueInline);
  return emitDataValueInline(expr);
}

/** One-line rendering of a data literal field value. */
function emitDataValueInline(expr: Expr): string {
  if (expr.kind === "record_lit" || expr.kind === "array_lit") return emitDataLiteralInline(expr);
  if (expr.kind === "comprehension") return emitComprehension(expr, emitDataValueInline);
  if (expr.kind === "coalesce") return emitCoalesce(expr.coalesce);
  if (expr.kind === "literal") return expr.raw;
  return "";
}

/**
 * One-line rendering of a list comprehension. A comprehension always stays on one
 * line (no wrapping rule yet). `renderElement` renders the element expression
 * (data-only inline, or the step emitter's producing-value renderer).
 */
export function emitComprehension(
  expr: Extract<Expr, { kind: "comprehension" }>,
  renderElement: (e: Expr) => string,
): string {
  const src = expr.coalesce ? emitCoalesce(expr.coalesce) : expr.sourceVar;
  const filter = expr.filter ? ` if ${emitCondition(expr.filter)}` : "";
  return `[${renderElement(expr.element)} for ${expr.iterVar} in ${src}${filter}]`;
}

/** Render a call inside a condition, its arguments normalised like a call statement's. */
function emitCondCall(call: CondCall): string {
  return `${call.callee.value}(${formatArgs(call.args)})`;
}

/** Render an `if` / filter condition operand (`"string"`, `/regex/`, a number, `true` / `false`, a number field path, or a call). */
function emitCondOperand(operand: CondOperand): string {
  if (operand.kind === "string_literal") return `"${operand.value}"`;
  if (operand.kind === "regex") return `/${operand.source}/`;
  if (operand.kind === "number") return operand.raw;
  if (operand.kind === "boolean") return String(operand.value);
  if (operand.kind === "number_call") return emitCondCall(operand.call);
  return operand.path;
}

/**
 * Render an `if` / `else if` / comprehension-filter condition: one space around
 * `&&` / `||` and each comparison operator, none inside `( … )` or after `!`.
 */
export function emitCondition(cond: Condition): string {
  if (!("kind" in cond)) {
    const subject = cond.call ? emitCondCall(cond.call) : cond.subject;
    const coalesced = cond.coalesce ? `${subject} ?? ${emitCoalesceDefault(cond.coalesce.default)}` : subject;
    return `${coalesced} ${cond.operator} ${emitCondOperand(cond.operand)}`;
  }
  if (cond.kind === "and") return `${emitCondition(cond.left)} && ${emitCondition(cond.right)}`;
  if (cond.kind === "or") return `${emitCondition(cond.left)} || ${emitCondition(cond.right)}`;
  if (cond.kind === "not") return `!(${emitCondition(cond.cond)})`;
  return `(${emitCondition(cond.cond)})`;
}

/**
 * Render a postfix fold's value: the `SOURCE fold (acc: T = init, x) {` head line
 * plus the body (rendered by `renderBody`, the step emitter's `emitSteps`) and the
 * closing `}` at `ci`. `renderType` renders the accumulator type (the step
 * emitter's `renderTypeInline`), kept a callback so this leaf stays off `emit-decls`.
 */
export function emitFold(
  expr: Extract<Expr, { kind: "fold" }>,
  renderType: (t: TypeExpr) => string,
  renderBody: (body: StepDef[]) => string[],
  ci: string,
): ValueLines {
  const src = expr.coalesce ? emitCoalesce(expr.coalesce) : expr.sourceVar;
  const acc = `${expr.accName}: ${renderType(expr.accType)}${expr.accTypeOptional ? "?" : ""}`;
  const head = `${src} fold (${acc} = ${emitCoalesceDefault(expr.init)}, ${expr.elemName}) {`;
  return { head, tail: [...renderBody(expr.body), `${ci}}`] };
}

/** Render a coalesce `source ?? default` with single spaces around `??`. */
export function emitCoalesce(c: Coalesce): string {
  return `${c.source} ?? ${emitCoalesceDefault(c.default)}`;
}

/** Render a `??` default: a literal raw, a bare name, or an inline data literal. */
export function emitCoalesceDefault(d: CoalesceDefault): string {
  if (d.kind === "literal") return d.raw;
  if (d.kind === "name") return d.name;
  return emitDataLiteralInline(d.value);
}

/** The `{head}` first line plus `tail` continuation lines of an Expr value. */
export interface ValueLines {
  head: string;
  tail: string[];
}

/**
 * Lay out a record / array literal like a record type: one line if it fits
 * `LITERAL_WIDTH` at `ci`, otherwise one field / element per line with a trailing
 * comma on single-line values. `renderValue` renders a field / element value (so
 * the step emitter can route producing values through `emitExprFirstLine`, while
 * a data-only caller renders literals directly).
 */
export function emitLiteralLines(
  expr: Expr,
  renderValue: (e: Expr, ci: string, pad: string) => ValueLines,
  ci: string,
  pad: string,
): ValueLines {
  const inline = tryInlineLiteral(expr, renderValue, ci, pad);
  if (inline !== null && ci.length + inline.length <= LITERAL_WIDTH) {
    return { head: inline, tail: [] };
  }
  const fieldIndent = `${ci}${pad}`;
  if (expr.kind === "record_lit") {
    const tail: string[] = [];
    for (const f of expr.fields) {
      const v = renderValue(f.value, fieldIndent, pad);
      const prefix = `${fieldIndent}${f.name}: `;
      if (v.tail.length === 0) tail.push(`${prefix}${v.head},`);
      else tail.push(`${prefix}${v.head}`, ...v.tail);
    }
    tail.push(`${ci}}`);
    return { head: "{", tail };
  }
  const tail: string[] = [];
  for (const e of (expr as Extract<Expr, { kind: "array_lit" }>).elements) {
    const v = renderValue(e, fieldIndent, pad);
    if (v.tail.length === 0) tail.push(`${fieldIndent}${v.head},`);
    else tail.push(`${fieldIndent}${v.head}`, ...v.tail);
  }
  tail.push(`${ci}]`);
  return { head: "[", tail };
}

/** A one-line rendering of a literal, or null when any value needs multiple lines. */
function tryInlineLiteral(
  expr: Expr,
  renderValue: (e: Expr, ci: string, pad: string) => ValueLines,
  ci: string,
  pad: string,
): string | null {
  if (expr.kind === "record_lit") {
    if (expr.fields.length === 0) return "{}";
    const parts: string[] = [];
    for (const f of expr.fields) {
      const v = renderValue(f.value, ci, pad);
      if (v.tail.length > 0) return null;
      parts.push(`${f.name}: ${v.head}`);
    }
    return `{ ${parts.join(", ")} }`;
  }
  if (expr.kind === "array_lit") {
    const parts: string[] = [];
    for (const e of expr.elements) {
      const v = renderValue(e, ci, pad);
      if (v.tail.length > 0) return null;
      parts.push(v.head);
    }
    return `[${parts.join(", ")}]`;
  }
  return null;
}

/** Re-indent a dedented fenced script body for readable `.jh` output. */
export function emitFencedScriptBodyLines(body: string, lineIndent: string): string[] {
  return body.split("\n").map((line) => (line.length === 0 ? "" : `${lineIndent}${line}`));
}

/**
 * Decode a double-quoted literal's `raw` back to the inner body of its
 * triple-quoted (`"""…"""`) source form: strip the outer quotes and undo the
 * `\"` / `\\` escaping the parser applied. Used only as the fallback when
 * `trivia.rawBody` (the verbatim original body) is absent.
 */
export function decodeTripleQuotedInner(raw: string): string {
  return raw.slice(1, -1).replace(/\\"/g, '"');
}

/** Render a `returns <TypeName>` / `returns <alias>.<TypeName>` reference. */
export function typeRefText(ref: TypeRef): string {
  return ref.alias !== undefined ? `${ref.alias}.${ref.name}` : ref.name;
}

/**
 * Render a prompt's `returns` clause: an unquoted `returns <TypeName>` when it
 * names a type, or `returns "<schema>"`. The AST stores the schema with its
 * inner quotes decoded (the parser undoes `\"` → `"`); re-escape them so a
 * string enum (`status: "a" | "b"`) round-trips. Returns `""` when there is no
 * `returns`.
 */
export function returnsClause(spec: { returns?: string; returnsRef?: TypeRef }, prefix = " "): string {
  if (spec.returnsRef !== undefined) return `${prefix}returns ${typeRefText(spec.returnsRef)}`;
  if (!spec.returns) return "";
  return `${prefix}returns "${spec.returns.replace(/"/g, '\\"')}"`;
}

/**
 * Render a script's `returns` clause: like {@link returnsClause}, but a list
 * schema prints unquoted (`returns [T]`), its canonical form. Only scripts
 * accept that form; a prompt's parser takes a quoted schema or a type name.
 */
export function scriptReturnsClause(spec: { returns?: string; returnsRef?: TypeRef }, prefix = " "): string {
  if (spec.returnsRef === undefined && spec.returns?.trim().startsWith("[")) {
    return `${prefix}returns ${spec.returns.trim()}`;
  }
  return returnsClause(spec, prefix);
}

export function emitRef(
  ref: { value: string },
  args: Arg[] | undefined,
  closeIndent = "",
  bodyIndent = closeIndent,
): string {
  return `${ref.value}(${formatArgs(args, closeIndent, bodyIndent)})`;
}
