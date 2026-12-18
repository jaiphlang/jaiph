import type { ScriptDef, PromptDef, TypeDeclDef, Def, EnvEntry } from "../types";
import type { EnvClauseDecl } from "../env-reserved";
import { printType, unwrapOptional, type TypeExpr } from "../prompt-schema";
import type { Trivia } from "../parser";
import {
  decodeTripleQuotedInner,
  emitCoalesceDefault,
  emitComments,
  emitFencedScriptBodyLines,
  returnsClause,
  tn,
} from "./emit-shared";

// Declaration emitters (`script`, named `prompt`) shared by the module-level
// emitter (`emit.ts`) and the nested-declaration emitter (`emit-steps.ts`).
// `ci` is the base indent — "" at module level, the step indent for a nested
// declaration inside a def body. Kept in a leaf that imports only `emit-shared`
// so both callers reach it without an `emit.ts <-> emit-steps.ts` cycle.

/** One `env { }` entry: a bare key, or `NAME: value` in its source spelling. */
function emitEnvEntry(e: EnvEntry): string {
  const v = e.value;
  if (!v) return e.name;
  if ("raw" in v) return `${e.name}: ${v.raw}`;
  return `${e.name}: ${"host" in v.ref ? `host.${v.ref.host}` : v.ref.path.join(".")}`;
}

/**
 * The child-env clause suffix on a script / prompt / `import script`
 * declaration; empty when none. A flat `use` list stays flat. An `env` block
 * with one bare key stays on the declaration line (`env { KEY }`); otherwise
 * each entry gets its own line at `ci + pad`, and `}` closes at `ci`.
 */
export function emitUseClause(decl: EnvClauseDecl, ci = "", pad = "  "): string {
  if (decl.use?.length) return ` use ${decl.use.join(" ")}`;
  const env = decl.env;
  if (!env?.length) return "";
  if (env.length === 1 && !env[0]!.value) return ` env { ${env[0]!.name} }`;
  return ` env {\n${env.map((e) => `${ci}${pad}${emitEnvEntry(e)}`).join("\n")}\n${ci}}`;
}

// Width at which a record type / record literal is broken onto one field per
// line. A record that renders within this many columns stays on one line.
const RECORD_WIDTH = 80;

/**
 * Parameter list of a `def`, with a `: Type` suffix on each annotated parameter
 * (`def apply(r: Review, note)`, typed-records 7/11; an optional one prints
 * `name: string?`). An unannotated parameter is emitted bare, exactly as before.
 */
export function renderDefParams(def: Def): string {
  return renderParams(def.params, def.paramTypes, def.paramDefaults);
}

/**
 * Render a parameter list from its parallel maps: a `: Type` suffix on each
 * annotated parameter and a ` = default` suffix on each defaulted one (`def
 * greet(name: string = "world")`, parameter defaults). Shared by `def` and
 * named-`prompt` headers.
 */
export function renderParams(
  params: string[],
  paramTypes: Def["paramTypes"],
  paramDefaults: Def["paramDefaults"],
): string {
  return params
    .map((p) => {
      const d = paramDefaults?.[p];
      const t = paramTypes?.[p];
      if (t === undefined) return p;
      return d !== undefined ? `${p}: ${printType(t)} = ${emitCoalesceDefault(d)}` : `${p}: ${printType(t)}`;
    })
    .join(", ");
}

/**
 * Emit a type expression as one or more lines. A record that fits within
 * `RECORD_WIDTH` at `indent` stays on one line; a longer one is broken one field
 * per line with trailing commas, recursively. The first line carries no leading
 * indent (the caller prepends its prefix); later lines are fully indented.
 */
function emitTypeExprLines(t: TypeExpr, indent: string, pad: string): string[] {
  const inline = printType(t);
  if (t.kind !== "record" || t.fields.length === 0 || indent.length + inline.length <= RECORD_WIDTH) {
    return [inline];
  }
  const fieldIndent = indent + pad;
  const lines = ["{"];
  for (const f of t.fields) {
    const fieldPrefix = `${fieldIndent}${f.name}: `;
    const { type: ft, optional } = unwrapOptional(f.type);
    const opt = optional ? "?" : "";
    const valLines = emitTypeExprLines(ft, fieldIndent, pad);
    if (valLines.length === 1) {
      lines.push(`${fieldPrefix}${valLines[0]}${opt},`);
    } else {
      lines.push(`${fieldPrefix}${valLines[0]}`);
      for (let i = 1; i < valLines.length - 1; i += 1) lines.push(valLines[i]);
      lines.push(`${valLines[valLines.length - 1]}${opt},`);
    }
  }
  lines.push(`${indent}}`);
  return lines;
}

/** Emit a top-level `[export] type Name = <type_expr>` declaration. */
export function emitTypeDecl(decl: TypeDeclDef, ci: string, pad: string, exported: boolean): string[] {
  const lines: string[] = [];
  for (const c of emitComments(decl.comments ?? [])) lines.push(`${ci}${c}`);
  const header = `${ci}${exported ? "export " : ""}type ${decl.name} = `;
  const bodyLines = emitTypeExprLines(decl.type, ci, pad);
  lines.push(`${header}${bodyLines[0]}`);
  for (let i = 1; i < bodyLines.length; i += 1) lines.push(bodyLines[i]);
  return lines;
}

export function emitScriptDecl(
  script: ScriptDef,
  ci: string,
  pad: string,
  exported: boolean,
  trivia: Trivia,
): string[] {
  const lines: string[] = [];
  for (const c of emitComments(script.comments)) lines.push(`${ci}${c}`);
  const prefix = exported ? "export " : "";
  const useClause = emitUseClause(script, ci, pad);
  const bodyKind = tn(trivia, script).scriptBodyKind;
  const langTag = script.lang ?? "";
  const returns = returnsClause(script);
  if (bodyKind === "fenced" || script.body.includes("\n") || script.body.includes("'")) {
    lines.push(`${ci}${prefix}script ${script.name}${useClause} = ${langTag}'''`);
    lines.push(...emitFencedScriptBodyLines(script.body, `${ci}${pad}`));
    lines.push(`${ci}'''`);
    // `returns` goes on its own line after the closing fence (as for prompts).
    if (script.returns) lines.push(`${ci}${returnsClause(script, "")}`);
  } else if (tn(trivia, script).returnsOnNextLine && returns) {
    lines.push(`${ci}${prefix}script ${script.name}${useClause} = ${langTag}'${script.body}'`);
    lines.push(`${ci}${returnsClause(script, "")}`);
  } else {
    lines.push(`${ci}${prefix}script ${script.name}${useClause} = ${langTag}'${script.body}'${returns}`);
  }
  return lines;
}

export function emitPromptDecl(
  prompt: PromptDef,
  ci: string,
  pad: string,
  exported: boolean,
  trivia: Trivia,
): string[] {
  const lines: string[] = [];
  for (const c of emitComments(prompt.comments)) lines.push(`${ci}${c}`);
  const prefix = exported ? "export " : "";
  const useClause = emitUseClause(prompt, ci, pad);
  const paramList = renderParams(prompt.params, prompt.paramTypes, prompt.paramDefaults);
  const header = `${ci}${prefix}prompt ${prompt.name}(${paramList})${useClause} = `;
  const returns = returnsClause(prompt);
  if (tn(trivia, prompt).bodyKind === "triple_quoted") {
    const inner = decodeTripleQuotedInner(prompt.raw);
    lines.push(`${header}"""`);
    lines.push(...emitFencedScriptBodyLines(inner, `${ci}${pad}`));
    lines.push(`${ci}"""`);
    if (prompt.returns) lines.push(`${ci}${returnsClause(prompt, "")}`);
  } else {
    lines.push(`${header}${prompt.raw}${returns}`);
  }
  return lines;
}
