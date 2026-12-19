import type { Diagnostics } from "../diagnostics";
import type { EnvEntry, jaiphModule } from "../types";
import type { TypeExpr } from "../prompt-schema";
import { envEntryRefs } from "../env-reserved";
import { MODULE_FIELDS } from "../parser";
import { resolveSourceInfo } from "./validate-field-path";
import { moduleBindings, type Binding } from "./validate-step";

// `env { NAME: value }` const paths (`db.host`, `${db.host}`, `module.name`).
// A `host.KEY` grant read is the parser's and the CLI pre-flight's; this file
// checks only that a const path names a const visible at the clause and that
// its value is a string, number, or boolean.

const ENV_VALUE_MESSAGE = "env value must be a string, number, or boolean";

/** What the validator knows at one `env` clause. */
export interface EnvClauseCtx {
  ast: jaiphModule;
  /** Line of the declaration carrying the clause (a module const must come before it). */
  line: number;
  /** Static types of the record / array / typed consts visible at the clause. */
  recordTypes: Map<string, TypeExpr>;
  optionalTypes?: Map<string, TypeExpr>;
  /** A def-level binding visible at a nested declaration (undefined at module level). */
  localBinding?: (name: string) => Binding | undefined;
  /** Def-level `const`s declared later in the enclosing body (not yet visible). */
  pending?: Set<string>;
}

/** Why `base` is not a const readable at the clause, or undefined when it is. */
function baseError(base: string, ctx: EnvClauseCtx): string | undefined {
  const local = ctx.localBinding?.(base);
  if (local) {
    return local.kind === "const" ? undefined : `"${base}" is a ${local.kind}; an env value reads only a const or the module record`;
  }
  if (ctx.pending?.has(base)) return `const "${base}" is declared after this env clause; declare it first`;
  const moduleConst = (ctx.ast.envDecls ?? []).find((c) => c.name === base);
  if (moduleConst) {
    return moduleConst.loc.line < ctx.line ? undefined : `const "${base}" is declared after this env clause; declare it first`;
  }
  if (ctx.ast.imports.some((i) => i.alias === base)) {
    return `"${base}" is an import; a const is not imported, so an env value reads only this module's consts`;
  }
  const other = moduleBindings(ctx.ast).get(base);
  if (other) return `"${base}" is a ${other.kind}; an env value reads only a const or the module record`;
  return `unknown name "${base}" in env value; an env value reads only a const or the module record`;
}

/** The error for one const path, or undefined when it is a readable scalar. */
function envPathError(path: string[], ctx: EnvClauseCtx): string | undefined {
  const [base, ...fields] = path;
  const text = path.join(".");
  if (base === "module") {
    return fields.length === 1 && MODULE_FIELDS.includes(fields[0]!)
      ? undefined
      : `"${text}" is not a module field; use one of ${MODULE_FIELDS.map((f) => `module.${f}`).join(", ")}`;
  }
  const err = baseError(base!, ctx);
  if (err) return err;
  const info = resolveSourceInfo(text, { recordTypes: ctx.recordTypes, optionalTypes: ctx.optionalTypes });
  if (info.kind === "error") return info.message;
  if (info.kind === "plain") return fields.length === 0 ? undefined : `"${base}" is a string const and has no field "${fields[0]}"`;
  const t = info.type;
  if (info.optional || t.kind === "record" || t.kind === "array" || t.kind === "optional") return ENV_VALUE_MESSAGE;
  return undefined;
}

/** Report every bad const path in a declaration's `env { }` clause (`E_VALIDATE`). */
export function validateEnvClause(diag: Diagnostics, entries: EnvEntry[] | undefined, ctx: EnvClauseCtx): void {
  for (const entry of entries ?? []) {
    for (const ref of envEntryRefs(entry)) {
      if (!("path" in ref)) continue;
      const message = envPathError(ref.path, ctx);
      if (message) diag.capture(() => diag.error(ctx.ast.filePath, entry.loc.line, entry.loc.col, "E_VALIDATE", message));
    }
  }
}
