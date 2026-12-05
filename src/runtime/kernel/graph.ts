import { resolve } from "node:path";
import { loadModuleGraph, type ModuleGraph } from "../../transpiler";
import type { ScriptDef, Def, DefRef, PromptDef, LocalDecl, jaiphModule } from "../../types";
import type { TypeExpr } from "../../prompt-schema";
import { expandType, type TypeWorld } from "../../type-world";

export type RuntimeGraph = ModuleGraph;

export interface ResolvedDef {
  filePath: string;
  def: Def;
}

export interface ResolvedScript {
  filePath: string;
  script: ScriptDef;
}

export interface ResolvedPrompt {
  filePath: string;
  prompt: PromptDef;
}

/** Inject `ScriptDef` stubs for `import script` declarations so `resolveScriptRef` finds them. Idempotent. */
function attachScriptImportStubs(ast: jaiphModule): void {
  if (!ast.scriptImports) return;
  for (const si of ast.scriptImports) {
    if (ast.scripts.some((s) => s.name === si.alias)) continue;
    ast.scripts.push({
      name: si.alias,
      comments: [],
      body: "",
      // Carry the `use` clause so the stub's script spawns get the same
      // sterile-env + `--env`-grant contract as a named script, and the
      // `returns` type so a typed `import script … returns T` checks its output.
      ...(si.use ? { use: si.use } : {}),
      ...(si.returns !== undefined ? { returns: si.returns } : {}),
      ...(si.returnsRef !== undefined ? { returnsRef: si.returnsRef } : {}),
      loc: si.loc,
    });
  }
}

/**
 * Adapt a {@link ModuleGraph} for runtime dispatch by injecting `ScriptDef`
 * stubs for `import script` declarations so `resolveScriptRef` lookups
 * succeed for cross-module script imports. The injection mutates the AST
 * in-place; the helper is idempotent so repeated calls are safe.
 */
export function buildRuntimeGraph(
  source: string | ModuleGraph,
  workspaceRoot?: string,
): RuntimeGraph {
  const graph = typeof source === "string"
    ? loadModuleGraph(source, workspaceRoot)
    : source;
  for (const node of graph.modules.values()) {
    attachScriptImportStubs(node.ast);
  }
  return graph;
}

export function resolveDefRef(graph: RuntimeGraph, fromFile: string, ref: DefRef): ResolvedDef | null {
  const node = graph.modules.get(resolve(fromFile));
  if (!node) return null;
  const parts = ref.value.split(".");
  if (parts.length === 1) {
    const def = node.ast.defs.find((w) => w.name === parts[0]) ?? null;
    return def ? { filePath: node.filePath, def } : null;
  }
  const [alias, name] = parts;
  if (!alias || !name) return null;
  const importedFile = node.imports.get(alias);
  if (!importedFile) return null;
  const importedNode = graph.modules.get(importedFile);
  if (!importedNode) return null;
  const def = importedNode.ast.defs.find((w) => w.name === name) ?? null;
  return def ? { filePath: importedNode.filePath, def } : null;
}

export function resolvePromptRef(graph: RuntimeGraph, fromFile: string, ref: string): ResolvedPrompt | null {
  const node = graph.modules.get(resolve(fromFile));
  if (!node) return null;
  const parts = ref.split(".");
  if (parts.length === 1) {
    const prompt = node.ast.prompts?.find((p) => p.name === parts[0]) ?? null;
    return prompt ? { filePath: node.filePath, prompt } : null;
  }
  const [alias, name] = parts;
  if (!alias || !name) return null;
  const importedFile = node.imports.get(alias);
  if (!importedFile) return null;
  const importedNode = graph.modules.get(importedFile);
  if (!importedNode) return null;
  const prompt = importedNode.ast.prompts?.find((p) => p.name === name) ?? null;
  return prompt ? { filePath: importedNode.filePath, prompt } : null;
}

export function resolveScriptRef(graph: RuntimeGraph, fromFile: string, ref: string): ResolvedScript | null {
  const node = graph.modules.get(resolve(fromFile));
  if (!node) return null;
  const parts = ref.split(".");
  if (parts.length === 1) {
    const script = node.ast.scripts.find((s) => s.name === parts[0]) ?? null;
    return script ? { filePath: node.filePath, script } : null;
  }
  const [alias, name] = parts;
  if (!alias || !name) return null;
  const importedFile = node.imports.get(alias);
  if (!importedFile) return null;
  const importedNode = graph.modules.get(importedFile);
  if (!importedNode) return null;
  const script = importedNode.ast.scripts.find((s) => s.name === name) ?? null;
  return script ? { filePath: importedNode.filePath, script } : null;
}

function returnTypeIsRecord(rt: TypeExpr | undefined, filePath: string, world: TypeWorld): boolean {
  if (rt === undefined) return false;
  const ex = expandType(rt, filePath, world);
  return ex.ok && (ex.type.kind === "record" || ex.type.kind === "array");
}

/**
 * True when the async call behind a handle's `ref` is declared to return a
 * record or array (a typed `def … : T` / `script … returns T`). `for` over such
 * a handle resolves it and iterates the array; an untyped handle keeps its
 * opaque token. Pure — it inspects the ref's declaration, never forces anything.
 * A nested def-local declaration wins over a module / imported one, as in dispatch.
 */
export function asyncHandleYieldsRecord(
  graph: RuntimeGraph,
  world: TypeWorld,
  fromFile: string,
  locals: Map<string, LocalDecl> | undefined,
  ref: string | undefined,
): boolean {
  if (ref === undefined) return false;
  const local = locals?.get(ref);
  if (local) {
    if (local.kind === "def") return returnTypeIsRecord(local.def.returnType, fromFile, world);
    if (local.kind === "script") return local.script.returns !== undefined || local.script.returnsRef !== undefined;
    return false;
  }
  const def = resolveDefRef(graph, fromFile, { value: ref, loc: { line: 1, col: 1 } });
  if (def) return returnTypeIsRecord(def.def.returnType, def.filePath, world);
  const sc = resolveScriptRef(graph, fromFile, ref);
  if (sc) return sc.script.returns !== undefined || sc.script.returnsRef !== undefined;
  return false;
}
