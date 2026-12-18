import type { ModuleGraph } from "../../transpiler";
import type { StepDef } from "../../types";
import { envGrantKeys } from "../../env-reserved";

/**
 * Host-side pre-flight for `use` / `env { }` clauses, computed before any
 * process is spawned (same fail-fast stage as the credential pre-flight and
 * `resolveEnvPairs`). Script environments are sterile: a requested key (a
 * `use` key, a bare `env { KEY }`, or a `host.KEY` / `${host.KEY}` read in a
 * binding; `envGrantKeys`) reaches its subprocess only when the operator
 * granted it with `--env KEY[=VALUE]`. `jaiph run`, `jaiph serve`, and
 * `jaiph mcp` refuse to start when such a key anywhere in the import graph is
 * not granted —
 * running would only fail later and deeper. Extra `--env` keys no script
 * `use`s are allowed. `jaiph test` skips this pre-flight (a mocked script
 * never needs the value; an ungranted key is simply absent in the spawn).
 */
export interface UseEnvPlan {
  errors: string[];
}

/** One `use` declaration site, for error messages. */
interface UseSite {
  key: string;
  /** "script" or "prompt" — the kind of definition that requested the key. */
  kind: string;
  name: string;
  filePath: string;
}

/**
 * Collect `use` sites from a def's step tree: nested `script` / named `prompt`
 * declarations (which carry their own `use`), recursing into nested defs and
 * every control-flow / recovery body.
 */
function collectNestedUseSites(steps: StepDef[], filePath: string, sites: UseSite[]): void {
  for (const s of steps) {
    if (s.type === "local_decl") {
      if (s.decl.kind === "script") {
        for (const key of envGrantKeys(s.decl.script)) {
          sites.push({ key, kind: "script", name: s.decl.script.name, filePath });
        }
      } else if (s.decl.kind === "prompt") {
        for (const key of envGrantKeys(s.decl.prompt)) {
          sites.push({ key, kind: "prompt", name: s.decl.prompt.name, filePath });
        }
      } else {
        collectNestedUseSites(s.decl.def.steps, filePath, sites);
      }
      continue;
    }
    if (s.type === "exec") {
      if (s.catch) collectNestedUseSites("single" in s.catch ? [s.catch.single] : s.catch.block, filePath, sites);
      if (s.recover) collectNestedUseSites("single" in s.recover ? [s.recover.single] : s.recover.block, filePath, sites);
      continue;
    }
    if (s.type === "if") {
      collectNestedUseSites(s.body, filePath, sites);
      if (s.elseBody) collectNestedUseSites(s.elseBody, filePath, sites);
      continue;
    }
    if (s.type === "for_each") {
      collectNestedUseSites(s.body, filePath, sites);
    }
  }
}

/** Every `use` key declared on named scripts, `import script` lines, and named prompts, graph-wide. */
function collectUseSites(graph: ModuleGraph): UseSite[] {
  const sites: UseSite[] = [];
  for (const node of graph.modules.values()) {
    for (const script of node.ast.scripts) {
      for (const key of envGrantKeys(script)) {
        sites.push({ key, kind: "script", name: script.name, filePath: node.filePath });
      }
    }
    for (const si of node.ast.scriptImports ?? []) {
      for (const key of envGrantKeys(si)) {
        sites.push({ key, kind: "script", name: si.alias, filePath: node.filePath });
      }
    }
    for (const prompt of node.ast.prompts ?? []) {
      for (const key of envGrantKeys(prompt)) {
        sites.push({ key, kind: "prompt", name: prompt.name, filePath: node.filePath });
      }
    }
    for (const def of node.ast.defs) {
      collectNestedUseSites(def.steps, node.filePath, sites);
    }
  }
  return sites;
}

export function planUseEnvs(graph: ModuleGraph, grantedKeys: ReadonlySet<string>): UseEnvPlan {
  const plan: UseEnvPlan = { errors: [] };
  const reported = new Set<string>();
  for (const site of collectUseSites(graph)) {
    if (grantedKeys.has(site.key)) continue;
    const dedupeKey = JSON.stringify([site.key, site.kind, site.name, site.filePath]);
    if (reported.has(dedupeKey)) continue;
    reported.add(dedupeKey);
    plan.errors.push(
      `E_ENV_MISSING ${site.kind} ${site.name} (${site.filePath}) uses ${site.key} but it was not granted; pass --env ${site.key} or --env ${site.key}=VALUE`,
    );
  }
  return plan;
}
