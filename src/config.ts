import type { EnvDeclDef, DefMetadata } from "./types";
import { configValueHasInterpolation } from "./parser";
import { FIELD_PATH_SRC, IDENT_SRC, parseFieldPath, resolveIndexNames, type PathHop } from "./field-path";

/**
 * Substitute `${var}` / `${var.field}` references with their resolved values.
 *
 * When `quoteValue` is supplied, every substituted value is passed through it
 * first. Shell-fallthrough lines pass `shellQuote` here so caller-controlled
 * values (params, captures, `for_each` iterators, channel payloads) are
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
  recordPath?: (base: string, hops: PathHop[]) => string | undefined,
  /**
   * Declared parameter names of the current scope. A name in this list is a
   * parameter of the running def / rule, so when it is unbound it resolves to
   * `""` and never falls through to a same-named environment variable — an
   * absent parameter must not read the runner's env.
   */
  declaredParams?: readonly string[],
): string {
  const lookup = (key: string): string => {
    const bound = vars.get(key);
    if (bound !== undefined) return bound;
    if (declaredParams?.includes(key)) return "";
    return env?.[key] ?? "";
  };
  const q = quoteValue ?? ((s: string) => s);
  assertNoUnresolvedInterpolation(input);
  // One pass resolves `${name}` / `${name.field}` / `${xs[0]}` / `${xs.length}`
  // and decodes the `\$` escape to a literal `$`. The `\$` alternative comes first
  // and the `${…}` alternative has a `(?<!\\)` guard, so an escaped `\${x}` is
  // never treated as a reference; a resolved value is returned by the callback and
  // never re-scanned, so a value that happens to contain `${…}` or `\$` is passed
  // through unchanged. A `[name]` index is resolved to the name's current value so
  // the record walker only sees concrete indices.
  return input.replace(
    new RegExp(`\\\\\\$|(?<!\\\\)\\$\\{(${FIELD_PATH_SRC})\\}`, "g"),
    (m, path: string) => {
      if (m === "\\$") return "$";
      const { base, hops } = parseFieldPath(path);
      const resolved = resolveIndexNames(hops, (n) => vars.get(n) ?? env?.[n]);
      if (moduleField && base === "module") {
        return q(moduleField(hops[0]?.kind === "field" ? hops[0].name : undefined));
      }
      if (recordPath) {
        const rv = recordPath(base, resolved);
        if (rv !== undefined) return q(rv);
      }
      if (hops.length === 0) return q(lookup(base));
      // A dotted base that is not a record binding: the compiler rejects field
      // access on non-records, so this is defensive. At config time (no
      // `recordPath`) keep the legacy JSON-text fallback for a base holding JSON.
      if (recordPath) return q("");
      const raw = lookup(base);
      try {
        const obj = JSON.parse(raw);
        const field = hops[0]?.kind === "field" ? hops[0].name : undefined;
        return q(obj != null && typeof obj === "object" && field !== undefined && field in obj ? jsonFieldText(obj[field]) : "");
      } catch {
        return q("");
      }
    },
  );
}

/** `${name}` / `${name.field…}` / `${xs[0]}` / `${xs.length}` — the resolvable template reference forms. */
const RESOLVABLE_REF_RE = new RegExp(`^\\$\\{${FIELD_PATH_SRC}\\}`);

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

/**
 * Runtime reader for a def-level config reference (`${p}`, `${p.a.b}`): the
 * reference's text (a record field's canonical text, a scalar / enum parameter's
 * value, a module const, an env var), or `undefined` when the value is absent.
 * Supplied by the runtime, which holds the def's parameter records.
 */
export type ConfigRefReader = (path: string) => string | undefined;

/** `\$`, `${path}`, or `${path ?? default}` (quoted, number / boolean, or name default) in a config value. */
const CONFIG_REF_RE = new RegExp(
  `\\\\\\$|(?<!\\\\)\\$\\{(${FIELD_PATH_SRC})(?: \\?\\? (?:"((?:[^"\\\\]|\\\\.)*)"|(-?[0-9]+(?:\\.[0-9]+)?|${IDENT_SRC})))?\\}`,
  "g",
);

/** Resolve every config reference through `readRef`; an absent value takes its `??` default. */
function interpolateConfigRefs(value: string, readRef: ConfigRefReader): string {
  return value.replace(CONFIG_REF_RE, (m, path: string, strInner: string | undefined, bare: string | undefined) => {
    if (m === "\\$") return "$";
    const v = readRef(path);
    if (v !== undefined) return v;
    if (strInner !== undefined) return interpolateConfigRefs(strInner.replace(/\\"/g, '"'), readRef);
    if (bare === undefined) return "";
    if (bare === "true" || bare === "false" || /^-?[0-9]/.test(bare)) return bare;
    return readRef(bare) ?? "";
  });
}

function interpolateStringField(
  value: string,
  vars: Map<string, string>,
  env?: NodeJS.ProcessEnv,
  readRef?: ConfigRefReader,
): string {
  if (!configValueHasInterpolation(value)) return value;
  // Module config has no def scope: references read `vars` / `env`, and a `??`
  // default applies when the name is unbound (plain `interpolate` rejects `??`).
  const read: ConfigRefReader =
    readRef ??
    ((path) => (parseFieldPath(path).hops.length > 0 ? interpolate(`\${${path}}`, vars, env) : (vars.get(path) ?? env?.[path])));
  return interpolateConfigRefs(value, read);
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

/**
 * Resolve `${…}` references in workflow/module metadata string fields. With
 * `readRef` (def-level config at run time) every reference, including a typed
 * parameter's field path and a `??` coalesce, resolves through it; without it
 * (module config) references read `vars` / `env`.
 */
export function interpolateDefMetadata(
  metadata: DefMetadata,
  vars: Map<string, string>,
  env?: NodeJS.ProcessEnv,
  readRef?: ConfigRefReader,
): DefMetadata {
  const out: DefMetadata = {};
  if (metadata.agent) {
    out.agent = {};
    if (metadata.agent.model !== undefined) {
      out.agent.model = interpolateStringField(metadata.agent.model, vars, env, readRef);
    }
    if (metadata.agent.command !== undefined) {
      out.agent.command = interpolateStringField(metadata.agent.command, vars, env, readRef);
    }
    if (metadata.agent.backend !== undefined) {
      out.agent.backend = interpolateStringField(metadata.agent.backend, vars, env, readRef) as
        | "cursor"
        | "claude"
        | "codex";
    }
    if (metadata.agent.trustedWorkspace !== undefined) {
      out.agent.trustedWorkspace = interpolateStringField(metadata.agent.trustedWorkspace, vars, env, readRef);
    }
    if (metadata.agent.cursorFlags !== undefined) {
      out.agent.cursorFlags = interpolateStringField(metadata.agent.cursorFlags, vars, env, readRef);
    }
    if (metadata.agent.claudeFlags !== undefined) {
      out.agent.claudeFlags = interpolateStringField(metadata.agent.claudeFlags, vars, env, readRef);
    }
  }
  if (metadata.run) {
    out.run = { ...metadata.run };
    if (metadata.run.logsDir !== undefined) {
      out.run.logsDir = interpolateStringField(metadata.run.logsDir, vars, env, readRef);
    }
  }
  if (metadata.module) {
    out.module = {};
    if (metadata.module.name !== undefined) {
      out.module.name = interpolateStringField(metadata.module.name, vars, env, readRef);
    }
    if (metadata.module.version !== undefined) {
      out.module.version = interpolateStringField(metadata.module.version, vars, env, readRef);
    }
    if (metadata.module.description !== undefined) {
      out.module.description = interpolateStringField(metadata.module.description, vars, env, readRef);
    }
  }
  return out;
}
