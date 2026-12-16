import type { Arg, Condition, Expr, MatchArmBody, MatchPatternDef } from "../types";

/**
 * Label text helpers for the graph builder. Everything here returns raw text;
 * the emitter escapes it for Mermaid. Prompt bodies and fail messages are
 * summarized by their first non-blank line, capped at {@link SNIPPET_MAX}.
 */

const SNIPPET_MAX = 40;

/** Strip one layer of surrounding double quotes, if present. */
export function unquote(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
  return s;
}

/**
 * First non-blank line of `text`; when longer than 40 characters it is cut at
 * the last word boundary, trailing ` ,.;:` dropped, and `...` appended.
 */
export function snippet(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  if (line.length <= SNIPPET_MAX) return line;
  let cut = line.slice(0, SNIPPET_MAX);
  const space = cut.lastIndexOf(" ");
  if (space > 0) cut = cut.slice(0, space);
  return cut.replace(/[ ,.;:]+$/, "") + "...";
}

/** Compact one-line text of a data-only record / array literal, for labels. */
function literalText(expr: Expr): string {
  if (expr.kind === "record_lit") {
    return `{ ${expr.fields.map((f) => `${f.name}: ${literalText(f.value)}`).join(", ")} }`;
  }
  if (expr.kind === "array_lit") {
    return `[${expr.elements.map(literalText).join(", ")}]`;
  }
  return expr.kind === "literal" ? expr.raw : "";
}

export function argsText(args?: Arg[]): string {
  return (args ?? [])
    .map((a) =>
      a.kind === "var"
        ? a.name
        : a.kind === "record_lit"
          ? literalText(a.value)
          : a.kind === "coalesce"
            ? coalesceText(a.coalesce)
            : a.raw,
    )
    .join(", ");
}

/** Compact one-line text of a coalesce `source ?? default`, for labels. */
export function coalesceText(c: import("../types").Coalesce): string {
  const d = c.default;
  const def = d.kind === "literal" ? d.raw : d.kind === "name" ? d.name : literalText(d.value);
  return `${c.source} ?? ${def}`;
}

/**
 * Text of a plain value: a literal that is exactly `"${x}"` (or `${x}`) reads
 * as `x`; any other literal keeps its source form.
 */
export function plainText(expr: Expr): string {
  if (expr.kind === "literal") {
    const m = /^"?\$\{([A-Za-z_][A-Za-z0-9_.]*)\}"?$/.exec(expr.raw);
    return m ? m[1] : expr.raw;
  }
  if (expr.kind === "bare_ref") return expr.ref.value;
  if (expr.kind === "shell") return expr.command;
  return "";
}

/** A value Expr renders to no node (its value flows through unchanged). */
export function isPlainValue(expr: Expr): boolean {
  return expr.kind === "literal" || expr.kind === "bare_ref" || expr.kind === "shell";
}

/** `"first line of the prompt..."` or `name(args)` for a named prompt. */
export function promptText(expr: Extract<Expr, { kind: "prompt" }>): string {
  if (expr.name) return `${expr.name}(${argsText(expr.args)})`;
  return `"${snippet(unquote(expr.raw))}"`;
}

/** Source-form text of a non-`fail` match arm value, for a graph edge label. */
export function matchArmValueText(body: Exclude<MatchArmBody, { kind: "fail" }>): string {
  if (body.kind === "call") return `${body.callee.value}(${argsText(body.args)})`;
  if (body.kind === "var") return body.name;
  return body.raw;
}

/** Message text of a `fail`: a quoted literal is summarized like a prompt. */
export function failText(raw: string): string {
  const t = raw.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) return `"${snippet(unquote(t))}"`;
  return t;
}

export function inlineText(expr: Extract<Expr, { kind: "inline_script" }>): string {
  return `'${snippet(expr.body)}'(${argsText(expr.args)})`;
}

export function patternText(p: MatchPatternDef): string {
  if (p.kind === "string_literal") return `"${p.value}"`;
  if (p.kind === "regex") return `/${p.source}/`;
  if (p.kind === "boolean") return String(p.value);
  if (p.kind === "wildcard") return "_";
  return p.patterns.map(patternText).join(" | ");
}

/** `subject == "value"` / `f(x) == true && n < 7` / `!(…)` for an `if` diamond. */
export function conditionText(cond: Condition): string {
  if ("kind" in cond) {
    if (cond.kind === "and") return `${conditionText(cond.left)} && ${conditionText(cond.right)}`;
    if (cond.kind === "or") return `${conditionText(cond.left)} || ${conditionText(cond.right)}`;
    return cond.kind === "not" ? `!(${conditionText(cond.cond)})` : `(${conditionText(cond.cond)})`;
  }
  const o = cond.operand;
  let operand: string;
  if (o.kind === "string_literal") operand = `"${o.value}"`;
  else if (o.kind === "regex") operand = `/${o.source}/`;
  else if (o.kind === "number") operand = o.raw;
  else if (o.kind === "boolean") operand = String(o.value);
  else if (o.kind === "number_call") operand = o.call.text;
  else operand = o.path;
  const subject = cond.coalesce ? coalesceText(cond.coalesce) : cond.subject;
  return `${subject} ${cond.operator} ${operand}`;
}

/** A returned plain value is named on the edge to end only when it is short. */
export function returnLabel(text: string): string {
  return text !== "" && text.length <= 30 ? `return ${text}` : "return";
}
