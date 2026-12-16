/**
 * Named-type resolution, shared by the compile-time validator and the runtime.
 *
 * A `TypeWorld` is the flattened view of every module's `type` declarations,
 * built once from a module graph. `expandType` inlines every `type_ref` in a
 * type expression into its definition — following `alias.Name` across module
 * boundaries — and reports the three resolution failures the validator turns
 * into `E_VALIDATE`: an unknown name, a non-exported imported type, and a
 * recursive type. The runtime calls `expandType` to turn a prompt's or
 * script's `returns` type into the concrete record or list it checks output
 * against.
 *
 * Layer-0 leaf: imports only the AST shapes (`./types`) and the type grammar
 * (`./prompt-schema`); no I/O, no graph type.
 */

import type { jaiphModule } from "./types";
import { printType, type TypeExpr } from "./prompt-schema";

/** A module as seen by the resolver: its AST plus its import alias → path map. */
export interface ModuleLike {
  ast: jaiphModule;
  imports: Map<string, string>;
}

export interface TypeWorld {
  /** modulePath → (typeName → type body). */
  types: Map<string, Map<string, TypeExpr>>;
  /** modulePath → (import alias → target module path). */
  imports: Map<string, Map<string, string>>;
  /** modulePath → set of exported type names. */
  exported: Map<string, Set<string>>;
}

/** Build the world from every reachable module's `type` declarations. */
export function buildTypeWorld(modules: ReadonlyMap<string, ModuleLike>): TypeWorld {
  const world: TypeWorld = { types: new Map(), imports: new Map(), exported: new Map() };
  for (const [path, mod] of modules) {
    const types = new Map<string, TypeExpr>();
    const exported = new Set<string>();
    const exportNames = new Set(mod.ast.exports);
    for (const t of mod.ast.types ?? []) {
      types.set(t.name, t.type);
      if (exportNames.has(t.name)) exported.add(t.name);
    }
    world.types.set(path, types);
    world.exported.set(path, exported);
    world.imports.set(path, new Map(mod.imports));
  }
  return world;
}

/**
 * A resolution failure. `at` is the failing name's source position when that
 * name is written in the expression being expanded itself (not inside a type
 * it references), so a diagnostic can point at the token.
 */
export type ExpandError =
  | { kind: "unknown"; name: string; inScope: string[]; at?: { line: number; col: number } }
  | { kind: "not_exported"; name: string; alias: string; at?: { line: number; col: number } }
  | { kind: "cycle"; path: string[] };

export type ExpandResult = { ok: true; type: TypeExpr } | { ok: false; error: ExpandError };

/** The type names a module may reference: local names plus imported `alias.Name`. */
export function typesInScope(modulePath: string, world: TypeWorld): string[] {
  const names: string[] = [...(world.types.get(modulePath)?.keys() ?? [])];
  for (const [alias, target] of world.imports.get(modulePath) ?? []) {
    for (const name of world.exported.get(target) ?? []) names.push(`${alias}.${name}`);
  }
  return names.sort();
}

interface Frame {
  key: string;
  name: string;
}

/**
 * Fully expand `type`, inlining every `type_ref` into its definition. `stack`
 * carries the type refs on the current resolution path (module-qualified keys
 * plus display names) so a reference that revisits a path member is reported as
 * a cycle. `own` is false inside a referenced type's body. Returns the first
 * resolution failure, or the expanded expression.
 */
export function expandType(
  type: TypeExpr,
  modulePath: string,
  world: TypeWorld,
  stack: Frame[] = [],
  own = true,
): ExpandResult {
  if (type.kind === "scalar" || type.kind === "enum") return { ok: true, type };
  if (type.kind === "optional") {
    const inner = expandType(type.type, modulePath, world, stack, own);
    if (!inner.ok) return inner;
    return { ok: true, type: { kind: "optional", type: inner.type } };
  }
  if (type.kind === "array") {
    const el = expandType(type.element, modulePath, world, stack, own);
    if (!el.ok) return el;
    return { ok: true, type: { kind: "array", element: el.type } };
  }
  if (type.kind === "record") {
    const fields = [];
    for (const f of type.fields) {
      const ft = expandType(f.type, modulePath, world, stack, own);
      if (!ft.ok) return ft;
      fields.push({ name: f.name, type: ft.type });
    }
    return { ok: true, type: { kind: "record", fields } };
  }
  // type_ref
  const targetMod = type.alias ? world.imports.get(modulePath)?.get(type.alias) : modulePath;
  const label = type.alias ? `${type.alias}.${type.name}` : type.name;
  const at = own && type.loc ? { at: type.loc } : {};
  if (targetMod === undefined || !world.types.get(targetMod)?.has(type.name)) {
    return { ok: false, error: { kind: "unknown", name: label, inScope: typesInScope(modulePath, world), ...at } };
  }
  if (type.alias !== undefined && !(world.exported.get(targetMod)?.has(type.name) ?? false)) {
    return { ok: false, error: { kind: "not_exported", name: type.name, alias: type.alias, ...at } };
  }
  const key = `${targetMod}::${type.name}`;
  const hit = stack.findIndex((f) => f.key === key);
  if (hit >= 0) {
    return { ok: false, error: { kind: "cycle", path: [...stack.slice(hit).map((f) => f.name), type.name] } };
  }
  const body = world.types.get(targetMod)!.get(type.name)!;
  const expanded = expandType(body, targetMod, world, [...stack, { key, name: type.name }], false);
  // Carry the alias's declared name onto a record body so field-access
  // diagnostics can name the type (`not defined on Config`) rather than fall
  // back to "the record type". Anonymous (inline) records keep `name` unset.
  if (expanded.ok && expanded.type.kind === "record") {
    return { ok: true, type: { ...expanded.type, name: type.name } };
  }
  return expanded;
}

/** Validate one `type Name = <body>` declaration: expand its body, seeded with itself. */
export function checkTypeDecl(name: string, body: TypeExpr, modulePath: string, world: TypeWorld): ExpandResult {
  return expandType(body, modulePath, world, [{ key: `${modulePath}::${name}`, name }]);
}

/** The name an expansion error is reported under: the type name for a `type_ref`, else the printed type. */
function rootName(type: TypeExpr): string {
  return type.kind === "type_ref" ? type.name : printType(type);
}

/**
 * Resolve a `returns` type to the concrete type output is checked against,
 * with every type name expanded. A prompt returns a record; a script returns a
 * record or a list `[T]`. `type` is undefined when there is no `returns`. One
 * rule for the validator, the live prompt and script checks, and the `mock
 * script` check.
 */
export function resolveReturnsType(
  returns: TypeExpr | undefined,
  modulePath: string,
  world: TypeWorld,
  kind: "prompt" | "script",
): { ok: true; type?: TypeExpr } | { ok: false; message: string; at?: { line: number; col: number } } {
  if (returns === undefined) return { ok: true };
  const res = expandType(returns, modulePath, world);
  if (!res.ok) return { ok: false, message: expandErrorMessage(res.error, rootName(returns)), ...errorAt(res.error) };
  if (res.type.kind === "record" || (kind === "script" && res.type.kind === "array")) return res;
  // A name is quoted like every other name in a message; an inline type is
  // printed bare, since its enum values carry quotes of their own.
  const label = returns.kind === "type_ref" ? `"${printType(returns)}"` : printType(returns);
  const message = kind === "script" ? `returns type ${label} must be a record or a list` : `returns type ${label} must be a record`;
  return { ok: false, message, ...(returns.loc ? { at: returns.loc } : {}) };
}

/** `{ at }` for an error that carries the failing name's position, else `{}`. */
export function errorAt(error: ExpandError): { at?: { line: number; col: number } } {
  return error.kind !== "cycle" && error.at ? { at: error.at } : {};
}

/** Render an {@link ExpandError} as the `E_VALIDATE` message text for `rootName`. */
export function expandErrorMessage(error: ExpandError, rootName: string): string {
  if (error.kind === "cycle") {
    return `recursive type "${rootName}": ${error.path.join(" -> ")}`;
  }
  if (error.kind === "not_exported") {
    return `"${error.name}" is not exported from module "${error.alias}"`;
  }
  const scope = error.inScope.length ? error.inScope.join(", ") : "(none)";
  return `unknown type "${error.name}"; types in scope: ${scope}`;
}
