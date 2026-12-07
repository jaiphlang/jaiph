/**
 * Validate Jaiph string content (log, logerr, fail, prompt, return, send literal).
 *
 * Enforces canonical interpolation:
 * - ${varName} is the only supported form (named parameters, const, captures).
 * - Bare $varName, $N, and braced numeric ${1} are rejected.
 * - ${var:-fallback} and other shell parameter expansion forms are rejected.
 * - Unescaped backticks are rejected.
 * - $(...) command substitution is rejected in orchestration contexts.
 */

import { jaiphError } from "../errors";
import type { TypeExpr } from "../prompt-schema";
import { IDENT_SRC, PATH_HOP_SRC } from "../field-path";
import { topFieldNames } from "./validate-field-path";
// `extractInlineCaptures` now lives in the parse layer (it needs `parseCallRef`);
// imported through the parse public entry and re-exported so compile-time callers
// keep importing it from this module. The strict `${…}` interpolation syntax
// check runs at parse time (`validateInterpolation`); the validator keeps only
// the semantic checks below (unknown identifier, dotted-field typing, captures).
import { extractInlineCaptures } from "../parser";
export { extractInlineCaptures };
export type { InlineCapture } from "../parser";

export interface DotFieldRef {
  /** The whole reference path: `r.a.b`, `xs[0]`, `xs.length`, `r.rows[0].cells[2]`. */
  path: string;
}

// A braced reference with at least one hop (field, index, or length):
// `${r.a}`, `${r.a.b.c}`, `${xs[0]}`, `${xs.length}`, `${r.rows[0].cells[2]}`.
const DOT_FIELD_RE = new RegExp(`\\$\\{(${IDENT_SRC}${PATH_HOP_SRC}+)\\}`, "g");

const SIMPLE_BRACED_IDENT = /\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

/**
 * Ensure `${name}` references are defined: named bindings in `knownVars`.
 * Positional `${argN}` access is not supported — use declared parameter names.
 */
export function validateSimpleInterpolationIdentifiers(
  content: string,
  filePath: string,
  line: number,
  col: number,
  context: string,
  knownVars: Set<string>,
  scopeLabel: "def",
  /** Record-typed bindings (name → resolved type): enables the legacy `${base_field}` export form. */
  recordTypes?: Map<string, TypeExpr>,
  /** Extra variable names from `call() catch` bindings. */
  recoverBindings?: Set<string>,
  /** Script names in the current module — `${scriptName}` is rejected because scripts cannot be interpolated. */
  localScripts?: Set<string>,
): void {
  const re = new RegExp(SIMPLE_BRACED_IDENT.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m.index > 0 && content[m.index - 1] === "\\") continue; // escaped `\${…}` is literal.
    const name = m[1]!;
    if (recoverBindings?.has(name)) {
      continue;
    }
    if (knownVars.has(name)) {
      continue;
    }
    if (recordTypes) {
      let okUnderscore = false;
      for (const [captureName, type] of recordTypes) {
        const prefix = `${captureName}_`;
        if (name.startsWith(prefix)) {
          const fieldName = name.slice(prefix.length);
          if (fieldName && topFieldNames(type).includes(fieldName)) {
            okUnderscore = true;
            break;
          }
        }
      }
      if (okUnderscore) {
        continue;
      }
    }
    if (localScripts?.has(name)) {
      throw jaiphError(
        filePath,
        line,
        col,
        "E_VALIDATE",
        `scripts cannot be interpolated; "${name}" is a script definition`,
      );
    }
    throw jaiphError(
      filePath,
      line,
      col,
      "E_VALIDATE",
      `unknown identifier "${name}" in ${context}; declare it with \`const\`, use a capture, or add a ${scopeLabel} parameter`,
    );
  }
}

/** Extract `${var.a.b}` / `${xs[0]}` / `${xs.length}` references from string content (unquoted). */
export function extractDotFieldRefs(content: string): DotFieldRef[] {
  const refs: DotFieldRef[] = [];
  const re = new RegExp(DOT_FIELD_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m.index > 0 && content[m.index - 1] === "\\") continue; // escaped `\${…}` is literal.
    refs.push({ path: m[1]! });
  }
  return refs;
}

/**
 * Strip outer double quotes from a string if present.
 */
export function stripDoubleQuotes(s: string): string {
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1);
  }
  return s;
}
