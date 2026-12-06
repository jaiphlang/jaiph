import type { EnvDeclDef, DefMetadata } from "./types";
import { configValueHasInterpolation } from "./parser";

/**
 * Substitute `${var}` / `${var.field}` references with their resolved values.
 *
 * When `quoteValue` is supplied, every substituted value is passed through it
 * first. Shell-fallthrough lines pass `shellQuote` here so caller-controlled
 * values (params, captures, `for_lines` iterators, channel payloads) are
 * escaped before they reach `sh -c`, and can never introduce command
 * substitution or shell metacharacter breakouts. Non-shell positions
 * (const/return/send/say/prompt) omit it and keep the raw value.
 *
 * Lives here (config layer) rather than under `runtime/` so config resolution
 * can reuse it without importing upward into the runtime; the runtime imports
 * it downward through `runtime-arg-parser`.
 */
export function interpolate(
  input: string,
  vars: Map<string, string>,
  env?: NodeJS.ProcessEnv,
  quoteValue?: (s: string) => string,
  /**
   * Resolver for the builtin `module` record. Supplied by the runtime (which
   * knows the current file via `scope.filePath`); `interpolate` itself never
   * reads `process.cwd()` / `process.env` for it. When present, `${module.x}`
   * bypasses `vars` / `env` entirely so a stray env var named `module` cannot
   * affect the result; an unknown field throws (defensive — the compiler
   * already rejects it). When absent (config-time interpolation), `module` has
   * no special meaning and falls through to the normal lookup.
   */
  moduleField?: (field: string | undefined) => string,
  /**
   * Resolver for a record-typed binding (`${r}`, `${r.a.b.c}`). Supplied by the
   * runtime, which holds the parsed record value and walks the field path
   * without re-parsing JSON. Returns the field's canonical text, `""` for an
   * absent optional field, or `undefined` when `base` is not a record binding
   * (so the lookup falls through to `vars` / `env`). Absent at config time.
   */
  recordPath?: (base: string, segments: string[]) => string | undefined,
): string {
  const lookup = (key: string): string => vars.get(key) ?? env?.[key] ?? "";
  const q = quoteValue ?? ((s: string) => s);
  assertNoUnresolvedInterpolation(input);
  // One pass resolves `${name}` / `${name.field}` and decodes the `\$` escape to
  // a literal `$`. The `\$` alternative comes first and the `${…}` alternative
  // has a `(?<!\\)` guard, so an escaped `\${x}` is never treated as a reference;
  // a resolved value is returned by the callback and never re-scanned, so a value
  // that happens to contain `${…}` or `\$` is passed through unchanged.
  return input.replace(
    /\\\$|(?<!\\)\$\{([a-zA-Z_][a-zA-Z0-9_]*)((?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\}/g,
    (m, base: string, rest: string) => {
      if (m === "\\$") return "$";
      const segments = rest ? rest.split(".").slice(1) : [];
      if (moduleField && base === "module") return q(moduleField(segments[0]));
      if (recordPath) {
        const rv = recordPath(String(base), segments);
        if (rv !== undefined) return q(rv);
      }
      if (segments.length === 0) return q(lookup(String(base)));
      // A dotted base that is not a record binding: the compiler rejects field
      // access on non-records, so this is defensive. At config time (no
      // `recordPath`) keep the legacy JSON-text fallback for a base holding JSON.
      if (recordPath) return q("");
      const raw = lookup(String(base));
      try {
        const obj = JSON.parse(raw);
        const field = segments[0];
        return q(obj != null && typeof obj === "object" && field in obj ? jsonFieldText(obj[field]) : "");
      } catch {
        return q("");
      }
    },
  );
}

/** `${name}` / `${name.field…}` — the only resolvable template reference form. */
const RESOLVABLE_REF_RE = /^\$\{[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*\}/;

/**
 * Defensive guard: every unescaped `${` in a template must be a resolvable
 * reference. The compiler rejects every invalid interpolation, and `\$` escapes
 * a literal `$`, so a surviving `${…}` here would otherwise be printed verbatim
 * (silent wrong output). Treat it as an error instead. Only the template is
 * scanned, never a resolved value, so data that contains `${…}` is unaffected.
 */
function assertNoUnresolvedInterpolation(input: string): void {
  if (!input.includes("${")) return;
  for (let i = 0; i + 1 < input.length; i += 1) {
    if (input[i] !== "$" || input[i + 1] !== "{") continue;
    if (i > 0 && input[i - 1] === "\\") continue; // escaped `\${` is a literal.
    if (!RESOLVABLE_REF_RE.test(input.slice(i))) {
      throw new Error(
        `jaiph: unresolved interpolation "${input.slice(i).split("\n")[0]}" (write \\$ for a literal $)`,
      );
    }
  }
}

/**
 * Render a typed-prompt field value as text: a record or array field (an
 * array-of-records in a `returns` schema) stringifies to its JSON text so it
 * passes to a script / interpolation unchanged; a scalar / enum keeps its
 * plain string form.
 */
export function jsonFieldText(v: unknown): string {
  return v !== null && typeof v === "object" ? JSON.stringify(v) : String(v);
}

export type JaiphConfig = {
  agent?: {
    model?: string;
    command?: string;
    backend?: "cursor" | "claude" | "codex";
    trustedWorkspace?: string;
    cursorFlags?: string;
    claudeFlags?: string;
  };
  run?: {
    debug?: boolean;
    logsDir?: string;
  };
};

/** Convert in-file workflow metadata to JaiphConfig shape for runtime env resolution. */
export function metadataToConfig(metadata: DefMetadata | undefined): JaiphConfig {
  if (!metadata) {
    return {};
  }
  const cfg: JaiphConfig = {};
  if (metadata.agent) {
    cfg.agent = { ...metadata.agent };
  }
  if (metadata.run) {
    cfg.run = { ...metadata.run };
  }
  return cfg;
}

/** Resolve module-level `config { }` string interpolation from module `const` values and env. */
export function resolveModuleMetadata(
  mod: { metadata?: DefMetadata; envDecls?: EnvDeclDef[] },
  env?: NodeJS.ProcessEnv,
): DefMetadata | undefined {
  if (!mod.metadata) return undefined;
  const vars = buildConstVars(mod.envDecls, undefined, env);
  return interpolateDefMetadata(mod.metadata, vars, env);
}

function interpolateStringField(
  value: string,
  vars: Map<string, string>,
  env?: NodeJS.ProcessEnv,
): string {
  return configValueHasInterpolation(value) ? interpolate(value, vars, env) : value;
}

/** Build a variable map from module-level `const` declarations (with chained interpolation). */
export function buildConstVars(
  envDecls: EnvDeclDef[] | undefined,
  parent?: Map<string, string>,
  env?: NodeJS.ProcessEnv,
): Map<string, string> {
  const vars = new Map<string, string>(parent ? Array.from(parent.entries()) : []);
  if (!envDecls) return vars;
  for (const decl of envDecls) {
    vars.set(decl.name, interpolate(decl.value, vars, env));
  }
  return vars;
}

/** Resolve `${…}` references in workflow/module metadata string fields. */
export function interpolateDefMetadata(
  metadata: DefMetadata,
  vars: Map<string, string>,
  env?: NodeJS.ProcessEnv,
): DefMetadata {
  const out: DefMetadata = {};
  if (metadata.agent) {
    out.agent = {};
    if (metadata.agent.model !== undefined) {
      out.agent.model = interpolateStringField(metadata.agent.model, vars, env);
    }
    if (metadata.agent.command !== undefined) {
      out.agent.command = interpolateStringField(metadata.agent.command, vars, env);
    }
    if (metadata.agent.backend !== undefined) {
      out.agent.backend = interpolateStringField(metadata.agent.backend, vars, env) as
        | "cursor"
        | "claude"
        | "codex";
    }
    if (metadata.agent.trustedWorkspace !== undefined) {
      out.agent.trustedWorkspace = interpolateStringField(metadata.agent.trustedWorkspace, vars, env);
    }
    if (metadata.agent.cursorFlags !== undefined) {
      out.agent.cursorFlags = interpolateStringField(metadata.agent.cursorFlags, vars, env);
    }
    if (metadata.agent.claudeFlags !== undefined) {
      out.agent.claudeFlags = interpolateStringField(metadata.agent.claudeFlags, vars, env);
    }
  }
  if (metadata.run) {
    out.run = { ...metadata.run };
    if (metadata.run.logsDir !== undefined) {
      out.run.logsDir = interpolateStringField(metadata.run.logsDir, vars, env);
    }
  }
  if (metadata.module) {
    out.module = {};
    if (metadata.module.name !== undefined) {
      out.module.name = interpolateStringField(metadata.module.name, vars, env);
    }
    if (metadata.module.version !== undefined) {
      out.module.version = interpolateStringField(metadata.module.version, vars, env);
    }
    if (metadata.module.description !== undefined) {
      out.module.description = interpolateStringField(metadata.module.description, vars, env);
    }
  }
  return out;
}
