import { basename } from "node:path";
import type { jaiphModule, Def, CoalesceDefault, Expr } from "../../types";
import { optionalParamNames, unwrapOptional, type TypeExpr } from "../../prompt-schema";
import { expandType, type TypeWorld } from "../../type-world";
import { typeToJsonSchema, UNTYPED_PARAM_SCHEMA, type JsonSchema } from "../../type-json-schema";

/** JSON Schema fragment for one MCP tool input, built from the def's parameter types. */
export interface McpInputSchema {
  type: "object";
  properties: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties: false;
}

/** One exposed def: MCP surface plus the def symbol to invoke. */
export interface McpToolSpec {
  /** MCP tool name (`^[a-zA-Z0-9_-]{1,128}$`). */
  name: string;
  /** Def symbol in the entry module (`main` may differ from `name`). */
  def: string;
  description: string;
  /** Declared parameter names, in call order. */
  params: string[];
  inputSchema: McpInputSchema;
  /**
   * Expanded declared type per typed parameter (named types inlined), keyed by
   * name; only annotated parameters appear. Drives the strict entry check of a
   * typed `tools/call` / request body. Absent when no parameter is annotated.
   */
  paramTypes?: Record<string, TypeExpr>;
  /** Names of optional parameters (`def f(x: T?)`), omittable at the entry. */
  optionalParams?: string[];
  /**
   * Names of defaulted parameters (`def f(x: T = default)`, parameter defaults),
   * omittable at the entry (an omitted one takes its default). The default value is
   * also advertised in the input schema's `default`.
   */
  defaultParams?: string[];
  /**
   * JSON Schema of a definite record return (`def f(): T`, `T` a record). Present
   * only then; `tools/list` advertises it as `outputSchema` and a successful call
   * carries `structuredContent`. Absent for scalar / array / `: T?` / untyped
   * returns (MCP requires `outputSchema` to be an object).
   */
  outputSchema?: JsonSchema;
}

export interface DeriveToolsResult {
  tools: McpToolSpec[];
  /** Human-readable notes about skipped defs (stderr, never stdout). */
  warnings: string[];
}

/**
 * REST route names `jaiph serve` reserves at the top level. A def exposed under
 * one of these would be advertised in OpenAPI yet unreachable — the fixed route
 * wins (`POST /runs` hits the run-list route and `405`s) — so serve rejects the
 * collision at startup. MCP stdio has no routes and is unaffected.
 */
export const RESERVED_SERVE_ROUTES = ["runs", "defs", "mcp", "healthz", "docs", "openapi.json"];

/**
 * Throw if any tool's REST name collides with a reserved `jaiph serve` route.
 * Called only by `jaiph serve` at startup (not by MCP stdio); the error names the
 * offending def and the reserved route so the operator can rename the def.
 */
export function assertServeToolNames(tools: McpToolSpec[]): void {
  for (const t of tools) {
    if (RESERVED_SERVE_ROUTES.includes(t.name)) {
      throw new Error(
        `def "${t.def}" is exposed as "${t.name}", which collides with the reserved jaiph serve route "/${t.name}"; rename the def`,
      );
    }
  }
}

/**
 * Sanitize a file basename into an MCP tool name: strip the `.jh` suffix and
 * replace anything outside `[A-Za-z0-9_-]` with `_`.
 */
export function toolNameFromFile(inputAbs: string): string {
  const base = basename(inputAbs).replace(/\.jh$/, "");
  const slug = base.replace(/[^A-Za-z0-9_-]/g, "_");
  return slug.length > 0 ? slug.slice(0, 128) : "def";
}

/** The description text plus the per-parameter descriptions derived from one def's comments. */
interface DefDescription {
  description: string;
  /** `param` → description, from `# <param>: text` lines. Omits undescribed params. */
  paramDescriptions: Record<string, string>;
  /** False when no prose comment remained, so the fallback description was used. */
  hasDescription: boolean;
}

/**
 * Derive the tool description and per-parameter descriptions from a def's
 * leading comments. Shebang lines are dropped and the `#` prefix stripped. A
 * line of the form `# <name>: text` whose `name` is one of the def's parameters
 * becomes that parameter's description and is removed from the tool description;
 * every other non-empty line stays in the description. The fallback description
 * names the def and file when no prose line remains.
 */
function describeDef(wf: Def, inputAbs: string): DefDescription {
  const params = new Set(wf.params);
  const paramDescriptions: Record<string, string> = {};
  const descLines: string[] = [];
  for (const raw of wf.comments) {
    if (raw.startsWith("#!")) continue;
    const line = raw.replace(/^#\s?/, "").trimEnd();
    const paramLine = /^([^:\s]+):\s*(\S.*)$/.exec(line);
    if (paramLine && params.has(paramLine[1])) {
      paramDescriptions[paramLine[1]] = paramLine[2].trim();
      continue;
    }
    if (line.length > 0) descLines.push(line);
  }
  if (descLines.length > 0) {
    return { description: descLines.join("\n"), paramDescriptions, hasDescription: true };
  }
  return {
    description: `Run the "${wf.name}" def from ${basename(inputAbs)}.`,
    paramDescriptions,
    hasDescription: false,
  };
}

/**
 * Expand each annotated parameter's declared type (named / imported types inlined)
 * for the entry check and the JSON schema. The module is validated before tool
 * derivation, so an unexpandable type is not expected; defensively it is dropped,
 * leaving that parameter untyped (`string`), matching {@link schemaForParams}.
 */
function expandParamTypes(wf: Def, modulePath: string, world: TypeWorld): Record<string, TypeExpr> {
  const out: Record<string, TypeExpr> = {};
  for (const [name, t] of Object.entries(wf.paramTypes ?? {})) {
    // The definite type: optionality is carried by `optionalParams`.
    const ex = expandType(unwrapOptional(t).type, modulePath, world);
    if (ex.ok) out[name] = ex.type;
  }
  return out;
}

/**
 * The `outputSchema` for a def that returns a definite record (`def f(): T`, `T`
 * a record). `undefined` otherwise — scalar / array / `: T?` / untyped returns
 * stay text-only, because MCP requires `outputSchema` to be an object type.
 */
function recordReturnSchema(wf: Def, modulePath: string, world: TypeWorld): JsonSchema | undefined {
  if (wf.returnType === undefined || wf.returnType.kind === "optional") return undefined;
  const ex = expandType(wf.returnType, modulePath, world);
  if (!ex.ok || ex.type.kind !== "record") return undefined;
  return typeToJsonSchema(ex.type);
}

/**
 * Build the `inputSchema`: each parameter's property comes from its expanded type
 * (an untyped parameter is `{ "type": "string" }`), with any `# <param>: text`
 * description carried through, and `required` lists only the non-optional
 * parameters so `name: T?` parameters are left out.
 */
function schemaForParams(
  wf: Def,
  expandedTypes: Record<string, TypeExpr>,
  descriptions: Record<string, string>,
): McpInputSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  const optional = new Set(optionalParamNames(wf.paramTypes));
  const defaults = wf.paramDefaults ?? {};
  for (const p of wf.params) {
    const base = p in expandedTypes ? typeToJsonSchema(expandedTypes[p]!) : { ...UNTYPED_PARAM_SCHEMA };
    let prop: JsonSchema = p in descriptions ? { ...base, description: descriptions[p] } : base;
    // A defaulted parameter carries its default value as JSON and is left out of
    // `required` (parameter defaults, rule 6).
    if (p in defaults) {
      const json = coalesceDefaultToJson(defaults[p]!);
      if (json !== undefined) prop = { ...prop, default: json };
    }
    properties[p] = prop;
    if (!optional.has(p) && !(p in defaults)) required.push(p);
  }
  const schema: McpInputSchema = { type: "object", properties, additionalProperties: false };
  if (required.length > 0) schema.required = required;
  return schema;
}

/**
 * The JSON value a parameter default advertises in its schema `default`: a string /
 * number / boolean / record / array literal becomes that value. A bare-const-name
 * default resolves to no static value here (the runtime applies it), so it is left
 * out of the schema while the parameter still stays out of `required`.
 */
function coalesceDefaultToJson(d: CoalesceDefault): unknown {
  if (d.kind === "name") return undefined;
  if (d.kind === "data_lit") return exprLiteralToJson(d.value);
  try {
    return JSON.parse(d.raw);
  } catch {
    return undefined;
  }
}

/** Convert a data-only literal `Expr` (record / array / scalar) to its JSON value. */
function exprLiteralToJson(e: Expr): unknown {
  if (e.kind === "literal") {
    try {
      return JSON.parse(e.raw);
    } catch {
      return e.raw;
    }
  }
  if (e.kind === "array_lit") return e.elements.map(exprLiteralToJson);
  if (e.kind === "record_lit") {
    const out: Record<string, unknown> = {};
    for (const f of e.fields) out[f.name] = exprLiteralToJson(f.value);
    return out;
  }
  return undefined;
}

/**
 * Build one tool spec and append startup warnings for what an operator should
 * document: a def with no description comment, and every parameter missing a
 * `# <param>: text` description line. `jaiph mcp` / `jaiph serve` print these to
 * stderr; `jaiph run` never derives tools, so it never warns.
 */
function buildTool(
  wf: Def,
  name: string,
  def: string,
  inputAbs: string,
  world: TypeWorld,
  warnings: string[],
): McpToolSpec {
  const { description, paramDescriptions, hasDescription } = describeDef(wf, inputAbs);
  if (!hasDescription) {
    warnings.push(`def "${wf.name}" has no description comment; add a leading # comment line`);
  }
  for (const p of wf.params) {
    if (!(p in paramDescriptions)) {
      warnings.push(`def "${wf.name}" parameter "${p}" has no description; add a "# ${p}: …" comment line`);
    }
  }
  const expandedTypes = expandParamTypes(wf, inputAbs, world);
  const outputSchema = recordReturnSchema(wf, inputAbs, world);
  return {
    name,
    def,
    description,
    params: [...wf.params],
    inputSchema: schemaForParams(wf, expandedTypes, paramDescriptions),
    ...(Object.keys(expandedTypes).length > 0 ? { paramTypes: expandedTypes } : {}),
    ...(optionalParamNames(wf.paramTypes).length > 0 ? { optionalParams: optionalParamNames(wf.paramTypes) } : {}),
    ...(wf.paramDefaults && Object.keys(wf.paramDefaults).length > 0 ? { defaultParams: Object.keys(wf.paramDefaults) } : {}),
    ...(outputSchema !== undefined ? { outputSchema } : {}),
  };
}

/**
 * Derive the MCP tool list from the entry module.
 *
 * 1. Candidates are exported defs only. Zero exports → no tools.
 * 2. Skip `main` unless it is the only candidate; then expose it under the
 *    file basename (`deploy.jh` → `deploy`). `main` stays the `jaiph run`
 *    entrypoint, not a public tool next to other exports.
 */
export function deriveTools(mod: jaiphModule, inputAbs: string, world: TypeWorld): DeriveToolsResult {
  const warnings: string[] = [];
  const candidates = mod.defs.filter((w) => mod.exports.includes(w.name));
  if (candidates.length === 0) {
    warnings.push("no exported defs; nothing exposed as an MCP tool");
  }

  const tools: McpToolSpec[] = [];
  const taken = new Set<string>();
  const mainWf = candidates.find((w) => w.name === "main");
  const named = candidates.filter((w) => w.name !== "main");

  for (const wf of named) {
    tools.push(buildTool(wf, wf.name, wf.name, inputAbs, world, warnings));
    taken.add(wf.name);
  }

  if (mainWf) {
    if (named.length > 0) {
      warnings.push(
        'def "main" is not exposed as an MCP tool (other exported defs exist; main stays the `jaiph run` entrypoint)',
      );
    } else {
      const slug = toolNameFromFile(inputAbs);
      if (taken.has(slug)) {
        warnings.push(`def "main" skipped: tool name "${slug}" already taken`);
      } else {
        tools.push(buildTool(mainWf, slug, "main", inputAbs, world, warnings));
      }
    }
  }

  return { tools, warnings };
}
