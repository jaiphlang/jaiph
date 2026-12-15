import type { jaiphModule, DefMetadata, SourceLoc } from "../types";
import { configValueHasInterpolation } from "../parser";
import { Diagnostics } from "../diagnostics";
import { FIELD_PATH_SRC, parseFieldPath } from "../field-path";
import { validateSimpleInterpolationIdentifiers } from "./validate-string";
import { validateFieldAccess } from "./validate-field-path";
import { validateStringOptionals } from "./validate-coalesce";
import type { ValidatorCtx } from "./validate-step-ctx";

type StringField = {
  key: string;
  read: (meta: DefMetadata) => string | undefined;
};

const STRING_FIELDS: StringField[] = [
  { key: "agent.model", read: (m) => m.agent?.model },
  { key: "agent.command", read: (m) => m.agent?.command },
  { key: "agent.backend", read: (m) => m.agent?.backend },
  { key: "agent.trusted_workspace", read: (m) => m.agent?.trustedWorkspace },
  { key: "agent.cursor_flags", read: (m) => m.agent?.cursorFlags },
  { key: "agent.claude_flags", read: (m) => m.agent?.claudeFlags },
  { key: "run.logs_dir", read: (m) => m.run?.logsDir },
  { key: "module.name", read: (m) => m.module?.name },
  { key: "module.version", read: (m) => m.module?.version },
  { key: "module.description", read: (m) => m.module?.description },
];

function validateMetadataInterpolation(
  diag: Diagnostics,
  filePath: string,
  meta: DefMetadata | undefined,
  knownVars: Set<string>,
  scopeLabel: "def",
  line: number,
): void {
  if (!meta) return;
  for (const field of STRING_FIELDS) {
    const value = field.read(meta);
    if (value === undefined || !configValueHasInterpolation(value)) continue;
    diag.capture(() => {
      validateSimpleInterpolationIdentifiers(
        value,
        filePath,
        line,
        1,
        `config ${field.key}`,
        knownVars,
        scopeLabel,
      );
    });
  }
}

/** Module-level `config { }`: references resolve against module `const`s (and env at run time). */
export function validateConfigInto(ast: jaiphModule, diag: Diagnostics): void {
  const moduleVars = new Set<string>();
  if (ast.envDecls) {
    for (const decl of ast.envDecls) moduleVars.add(decl.name);
  }

  // A record / array const has no string form, so module config (plain strings) can't reference it.
  const literalConsts = new Set((ast.envDecls ?? []).filter((d) => d.literal).map((d) => d.name));
  const meta = ast.metadata;
  if (meta && literalConsts.size > 0) {
    for (const field of STRING_FIELDS) {
      const value = field.read(meta);
      if (value === undefined || !configValueHasInterpolation(value)) continue;
      const at = meta.loc?.[field.key] ?? { line: 1, col: 1 };
      for (const m of value.matchAll(CONFIG_REF_RE)) {
        const name = parseFieldPath(m[1]!).base;
        if (!literalConsts.has(name)) continue;
        diag.capture(() =>
          diag.error(
            ast.filePath,
            at.line,
            at.col + m.index!,
            "E_VALIDATE",
            `config ${field.key} cannot use record / array const "${name}"; config values are strings`,
          ),
        );
      }
    }
  }

  diag.capture(() => {
    validateMetadataInterpolation(diag, ast.filePath, ast.metadata, moduleVars, "def", 1);
  });
}

/** `${path}` / `${path ?? default}` in a config value (an escaped `\${` is literal). */
const CONFIG_REF_RE = new RegExp(`(?<!\\\\)\\$\\{(${FIELD_PATH_SRC})( \\?\\? (?:"(?:[^"\\\\]|\\\\.)*"|[^}]+))?\\}`, "g");

/**
 * Def-level `config { }`: every `${…}` reference resolves exactly like one in an
 * orchestration string of the def's root scope (`ctx`): a typed parameter's field
 * path must exist in its type, an optional value needs `??`, and an unknown name
 * is `E_VALIDATE` at the reference's line and column.
 */
export function validateDefConfig(meta: DefMetadata | undefined, defLoc: SourceLoc, ctx: ValidatorCtx): void {
  if (!meta) return;
  for (const field of STRING_FIELDS) {
    const value = field.read(meta);
    if (value === undefined || !configValueHasInterpolation(value)) continue;
    const at = meta.loc?.[field.key] ?? { line: defLoc.line, col: 1 };
    for (const m of value.matchAll(CONFIG_REF_RE)) {
      const loc = { line: at.line, col: at.col + m.index! };
      ctx.diag.capture(() => {
        if (m[2] !== undefined) {
          validateStringOptionals(m[0], loc, ctx);
          return;
        }
        if (parseFieldPath(m[1]!).hops.length > 0) {
          validateFieldAccess(m[1]!, loc, ctx, "use");
          return;
        }
        validateSimpleInterpolationIdentifiers(m[0], ctx.ast.filePath, loc.line, loc.col, `config ${field.key}`, ctx.knownVars, "def");
        validateStringOptionals(m[0], loc, ctx);
      });
    }
  }
}
