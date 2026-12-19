import type { Def, jaiphModule, LocalDecl, PromptDef, ScriptDef } from "../types";
import type { RefResolutionContext } from "./validate-ref-resolution";
import type { Binding } from "./validate-step-ctx";

// Helpers for validating nested (def-local) declarations: naming, the resolved
// symbol shape, and overlaying the locals visible at a step onto the module ref
// context. Split out of `validate.ts` to keep it under the analyzability line
// cap; the recursive block-scoped driver (`validateDef`) lives in
// `validate-def-scope.ts` and consumes these helpers.

/**
 * A nested declaration in lexical scope, resolved for ref lookups. A script
 * carries its def so a nested `script … returns T` can resolve its record type
 * at a call site, the same way module/imported scripts do.
 */
export type LocalSym =
  | { kind: "script"; script: ScriptDef }
  | { kind: "def"; def: Def }
  | { kind: "prompt"; prompt: PromptDef };

export function localDeclName(decl: LocalDecl): string {
  if (decl.kind === "script") return decl.script.name;
  if (decl.kind === "def") return decl.def.name;
  return decl.prompt.name;
}

export function localSymFromDecl(decl: LocalDecl): LocalSym {
  if (decl.kind === "def") return { kind: "def", def: decl.def };
  if (decl.kind === "prompt") return { kind: "prompt", prompt: decl.prompt };
  return { kind: "script", script: decl.script };
}

/**
 * The module's own top-level names, visible everywhere in the file: no binding
 * inside a def (parameter, `const`, capture, nested decl, …) may reuse one.
 */
export function moduleBindings(ast: jaiphModule): Map<string, Binding> {
  const out = new Map<string, Binding>();
  const add = (name: string, kind: string, line: number): void => {
    if (!out.has(name)) out.set(name, { kind, line });
  };
  for (const c of ast.envDecls ?? []) add(c.name, "const", c.loc.line);
  for (const d of ast.defs) add(d.name, "def", d.loc.line);
  for (const s of ast.scripts) add(s.name, "script", s.loc.line);
  for (const s of ast.scriptImports ?? []) add(s.alias, "import script", s.loc.line);
  for (const p of ast.prompts ?? []) add(p.name, "prompt", p.loc.line);
  for (const c of ast.channels) add(c.name, "channel", c.loc.line);
  for (const i of ast.imports) add(i.alias, "import", i.loc.line);
  for (const t of ast.types ?? []) add(t.name, "type", t.loc.line);
  return out;
}

/**
 * Overlay the nested declarations visible at a step onto the module ref context
 * so `run` / `prompt` targets resolve to a local (a local never reuses a module
 * name, so the overlay only adds).
 */
export function refCtxWithLocals(
  base: RefResolutionContext,
  locals: Map<string, LocalSym>,
): RefResolutionContext {
  if (locals.size === 0) return base;
  const localDefs = new Set(base.localDefs);
  const localScripts = new Set(base.localScripts);
  const localPrompts = new Set(base.localPrompts ?? []);
  const localDefsByName = new Map<string, Def>();
  const localPromptsByName = new Map<string, PromptDef>();
  for (const [name, sym] of locals) {
    if (sym.kind === "def") {
      localDefs.add(name);
      localDefsByName.set(name, sym.def);
    } else if (sym.kind === "prompt") {
      localPrompts.add(name);
      localPromptsByName.set(name, sym.prompt);
    } else {
      localScripts.add(name);
    }
  }
  return { ...base, localDefs, localScripts, localPrompts, localDefsByName, localPromptsByName };
}
