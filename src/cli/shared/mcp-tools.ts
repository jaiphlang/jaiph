import { basename } from "node:path";
import type { jaiphModule, Def } from "../../types";

/** JSON Schema fragment for one MCP tool parameter (all Jaiph params are strings). */
export interface McpParamSchema {
  type: "string";
  /** From a `# <param>: text` line in the def's leading comment, when present. */
  description?: string;
}

/** JSON Schema fragment for one MCP tool input (all Jaiph params are strings). */
export interface McpInputSchema {
  type: "object";
  properties: Record<string, McpParamSchema>;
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

function schemaForParams(params: string[], descriptions: Record<string, string>): McpInputSchema {
  const properties: Record<string, McpParamSchema> = {};
  for (const p of params) {
    properties[p] = p in descriptions ? { type: "string", description: descriptions[p] } : { type: "string" };
  }
  const schema: McpInputSchema = { type: "object", properties, additionalProperties: false };
  if (params.length > 0) schema.required = [...params];
  return schema;
}

/**
 * Build one tool spec and append startup warnings for what an operator should
 * document: a def with no description comment, and every parameter missing a
 * `# <param>: text` description line. `jaiph mcp` / `jaiph serve` print these to
 * stderr; `jaiph run` never derives tools, so it never warns.
 */
function buildTool(wf: Def, name: string, def: string, inputAbs: string, warnings: string[]): McpToolSpec {
  const { description, paramDescriptions, hasDescription } = describeDef(wf, inputAbs);
  if (!hasDescription) {
    warnings.push(`def "${wf.name}" has no description comment; add a leading # comment line`);
  }
  for (const p of wf.params) {
    if (!(p in paramDescriptions)) {
      warnings.push(`def "${wf.name}" parameter "${p}" has no description; add a "# ${p}: …" comment line`);
    }
  }
  return {
    name,
    def,
    description,
    params: [...wf.params],
    inputSchema: schemaForParams(wf.params, paramDescriptions),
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
export function deriveTools(mod: jaiphModule, inputAbs: string): DeriveToolsResult {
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
    tools.push(buildTool(wf, wf.name, wf.name, inputAbs, warnings));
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
        tools.push(buildTool(mainWf, slug, "main", inputAbs, warnings));
      }
    }
  }

  return { tools, warnings };
}
