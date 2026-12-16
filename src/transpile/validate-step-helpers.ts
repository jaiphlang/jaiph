import type { Diagnostics } from "../diagnostics";
import { findJaiphInterpolation, isJaiphInterpolationRef, jaiphInterpolationInScriptMessage, parseNestedCallArg, scanInlineCaptures } from "../parser";
import { schemaFieldNames } from "../prompt-schema";
import { optionalUseMessage, validateDottedRef, validateFieldAccess, type FieldContext } from "./validate-field-path";
import { validateCoalesce, validateStringOptionals } from "./validate-coalesce";
// Re-exported so the step / expr validators reach the optional-value helpers
// through this single already-imported module (keeps their fan-out at the cap).
export { validateCoalesce } from "./validate-coalesce";
export { optionalUseMessage, resolveSourceInfo } from "./validate-field-path";
import { classifyLiteralField } from "../literal-field";
export { checkCondOperandRef, checkPlainSubjectNumeric, checkSubjectLeaf, resolveForSource, resolveSubjectLeaf, validateDottedRef, wholeInterpolationPath } from "./validate-field-path";
import type { Arg, CoalesceDefault, Expr, jaiphModule, TypeRef } from "../types";
import type { TypeExpr } from "../prompt-schema";
import {
  lookupKind,
  validateRef,
  DEF_REF_EXPECT,
  type RefExpectMessages,
  type RefResolutionContext,
  type RefTargetKind,
} from "./validate-ref-resolution";
import type { SubstitutionValidateEnv } from "./validate-substitution";
import {
  extractDotFieldRefs,
  stripDoubleQuotes,
} from "./validate-string";
import type { ValidatorCtx } from "./validate-step-ctx";

// Shared call-shape, channel/route, inline-capture, and small string helpers
// used by both the step dispatcher (`validate-step.ts`) and the expression
// validators (`validate-expr.ts`). Split out of `validate-step.ts` to keep each
// file under the analyzability line cap.

// -- Channel/route helpers --------------------------------------------------

export function validateChannelRef(channel: string, loc: { line: number; col: number }, ctx: ValidatorCtx): void {
  const parts = channel.split(".");
  if (parts.length === 1) {
    if (!ctx.localChannels.has(channel)) {
      ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", `Channel "${channel}" is not defined`);
    }
    return;
  }
  if (parts.length !== 2) {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", `Channel "${channel}" is not defined`);
  }
  const [alias, importedChannel] = parts;
  const importedFile = ctx.importsByAlias.get(alias);
  if (!importedFile) {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", `Channel "${channel}" is not defined`);
  }
  const importedAst = ctx.importedAstCache.get(importedFile)!;
  const importedChannels = new Set(importedAst.channels.map((c) => c.name));
  if (!importedChannels.has(importedChannel)) {
    ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", `Channel "${channel}" is not defined`);
  }
}

export const ROUTE_REF_EXPECT: RefExpectMessages = DEF_REF_EXPECT;

export function resolveRouteTargetParams(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): number | undefined {
  const dotIdx = ref.indexOf(".");
  if (dotIdx >= 0) {
    const alias = ref.slice(0, dotIdx);
    const name = ref.slice(dotIdx + 1);
    const importPath = refCtx.importsByAlias.get(alias);
    if (!importPath) return undefined;
    const importedAst = refCtx.importedAstCache.get(importPath);
    if (!importedAst) return undefined;
    const wf = importedAst.defs.find((w) => w.name === name);
    return wf?.params.length;
  }
  const wf = ast.defs.find((w) => w.name === ref);
  return wf?.params.length;
}

// -- Inline string captures / dot-field refs --------------------------------

export function validateInlineStringCaptures(
  content: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  // Parse accepts any call-shaped `${ref(args)}`; reject an unparseable call ref
  // and a nested capture here, then resolve each valid ref.
  const f = ctx.ast.filePath;
  for (const cap of scanInlineCaptures(content)) {
    if (cap.ref === null) ctx.diag.error(f, loc.line, loc.col, "E_PARSE", cap.problem ?? `invalid inline call reference "${cap.body}"`);
    const nested = cap.args?.some((a) => a.kind === "literal" && /\$\{[A-Za-z_][A-Za-z0-9_.]*\s*\(/.test(a.raw));
    if (nested) ctx.diag.error(f, loc.line, loc.col, "E_PARSE", "cannot nest inline captures; extract to a const variable");
    validateNoShellRedirection(ctx.diag, f, loc, "run", cap.args);
    validateRef({ value: cap.ref!, loc }, ctx.ast, ctx.refCtx, { mode: "expect", expect: ctx.scope.runRefExpect });
  }
}

export function validateDotFieldRefs(
  content: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  // `${path ?? default}` coalesces and bare optional `${name}` uses are validated
  // and blanked out first (optional values); the remainder is dot-field refs.
  const stripped = validateStringOptionals(content, loc, ctx);
  for (const ref of extractDotFieldRefs(stripped)) {
    validateFieldAccess(ref.path, loc, ctx, "use");
  }
}

/**
 * Reject a bare `if` / `match` subject that names a `const` declared later in
 * the same def (use-before-declaration). Dotted subjects (`var.field`) are
 * handled by the subject resolver; non-`const` names are left untouched to
 * preserve prior behavior.
 */
export function validateSubjectForwardConst(
  subject: string,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  if (subject.includes(".")) return;
  if (ctx.forwardConsts?.has(subject)) {
    ctx.diag.error(
      ctx.ast.filePath,
      loc.line,
      loc.col,
      "E_VALIDATE",
      `unknown identifier "${subject}"; declare it with \`const\`, use a capture, or add a def parameter`,
    );
  }
}

// -- Shared call-shape helpers ----------------------------------------------

function hasShellRedirection(args: Arg[] | undefined): boolean {
  if (!args) return false;
  for (const a of args) {
    if (a.kind !== "literal") continue;
    let inQuote = false;
    const raw = a.raw;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '"' && (i === 0 || raw[i - 1] !== "\\")) {
        inQuote = !inQuote;
        continue;
      }
      if (!inQuote && (ch === ">" || ch === "|" || ch === "&")) {
        return true;
      }
    }
  }
  return false;
}

export function validateNoShellRedirection(
  diag: Diagnostics,
  filePath: string,
  loc: { line: number; col: number },
  keyword: string,
  args: Arg[] | undefined,
): void {
  if (!hasShellRedirection(args)) return;
  diag.error(
    filePath,
    loc.line,
    loc.col,
    "E_VALIDATE",
    `shell redirection (>, >>, |, &) is not supported with ${keyword}; use a script block for shell operations`,
  );
}

export function validateArgVarRefs(
  diag: Diagnostics,
  filePath: string,
  loc: { line: number; col: number },
  args: Arg[] | undefined,
  knownVars: Set<string>,
  recoverBindings: Set<string> | undefined,
  ctx: ValidatorCtx,
  optionalSlots?: Set<number>,
): void {
  if (!args) return;
  args.forEach((a, index) => {
    // An optional parameter (`name: T?`) is an optional slot: it accepts a `T?`
    // source as it is. Every other position is a `use` that needs `??` on an
    // optional source (rule 4).
    const context: FieldContext = optionalSlots?.has(index) ? "slot" : "use";
    if (a.kind === "record_lit") {
      validateDataLiteralArgRefs(a.value, loc, knownVars, recoverBindings, ctx);
      return;
    }
    if (a.kind === "coalesce") {
      // `f(<optional source> ?? <default>)` — a coalesce is a definite value in any
      // slot (optional values), so validate it.
      validateCoalesce(a.coalesce, ctx);
      return;
    }
    if (a.kind === "literal") {
      // Unquoted `${…}` is only valid inside strings. Call args must use bare
      // identifiers / bare IDENT.IDENT (or a quoted string that embeds ${…}).
      if (isJaiphInterpolationRef(a.raw)) {
        const bare = a.raw.slice(2, -1); // strip ${ }
        diag.error(
          filePath,
          loc.line,
          loc.col,
          "E_VALIDATE",
          `call arguments cannot use unquoted interpolation ${a.raw}; use bare ${bare.includes(".") ? "field access" : "identifier"}: ...(${bare})`,
        );
        return;
      }
      // Quoted strings may embed `${var.field}` — validate those fields.
      validateDotFieldRefs(a.raw, loc, ctx);
      return;
    }
    if (a.name.includes(".") || a.name.includes("[")) {
      // Bare `IDENT.…` / `xs[i]` / `xs.length` — deep field access, indexing, or
      // length passed as an argument. An optional leaf (incl. any `[index]`) is
      // accepted in an optional slot and needs `??` in a `use` slot.
      validateDottedRef(a.name, loc, ctx, context);
      return;
    }
    if (recoverBindings?.has(a.name)) return;
    // A bare name that is an optional source (`name: T?` parameter or an optional
    // capture) is accepted in an optional slot; in a `use` slot it needs `??` (rule 4).
    if (ctx.optionalTypes?.has(a.name)) {
      if (context === "use") {
        ctx.diag.error(ctx.ast.filePath, loc.line, loc.col, "E_VALIDATE", optionalUseMessage(a.name));
      }
      return;
    }
    if (knownVars.has(a.name)) return;
    diag.error(
      filePath,
      loc.line,
      loc.col,
      "E_VALIDATE",
      `unknown identifier "${a.name}" used as bare argument; declare it with "const", use a capture, or add a def parameter`,
    );
  });
}

/**
 * Validate a data-only record / array literal passed as a call argument: every
 * bare / dotted field reference resolves, and a `${…}` inside a string field
 * names a known field. Producing fields were already rejected at parse time.
 */
function validateDataLiteralArgRefs(
  value: Expr,
  loc: { line: number; col: number },
  knownVars: Set<string>,
  recoverBindings: Set<string> | undefined,
  ctx: ValidatorCtx,
): void {
  const values = value.kind === "record_lit"
    ? value.fields.map((f) => f.value)
    : value.kind === "array_lit"
      ? value.elements
      : [];
  for (const v of values) {
    if (v.kind === "record_lit" || v.kind === "array_lit") {
      validateDataLiteralArgRefs(v, loc, knownVars, recoverBindings, ctx);
      continue;
    }
    if (v.kind !== "literal") continue;
    const cls = classifyLiteralField(v.raw);
    if (!cls) continue;
    if (cls.kind === "string") {
      validateDotFieldRefs(cls.inner, loc, ctx);
    } else if (cls.kind === "ref") {
      if (cls.path.includes(".")) {
        validateDottedRef(cls.path, loc, ctx, "slot");
      } else if (!knownVars.has(cls.path) && !recoverBindings?.has(cls.path)) {
        ctx.diag.error(
          ctx.ast.filePath,
          loc.line,
          loc.col,
          "E_VALIDATE",
          `unknown identifier "${cls.path}" in record literal; declare it with "const", use a capture, or add a def parameter`,
        );
      }
    }
  }
}

/**
 * Managed calls written as call arguments (`foo(bar(x))`, `foo('echo $1'(x))`)
 * are stored as literal argument text. Recognize them with the parser's shared
 * recognizer and apply the same checks as a top-level call: the callee resolves,
 * the arity matches, bare-identifier arguments are known, and a one-line
 * inline-script body has no Jaiph interpolation or doubled shebang.
 */
export function validateNestedCallArgs(
  args: Arg[] | undefined,
  loc: { line: number; col: number },
  ctx: ValidatorCtx,
): void {
  const fp = ctx.ast.filePath;
  for (const arg of args ?? []) {
    if (arg.kind !== "literal") continue;
    const nested = parseNestedCallArg(arg.raw);
    if (!nested) continue;
    const nestedSlots = nested.kind === "call" ? calleeOptionalSlots(nested.ref, ctx.ast, ctx.refCtx) : undefined;
    if (nested.kind === "call") {
      validateRef({ value: nested.ref, loc }, ctx.ast, ctx.refCtx, {
        mode: "expect",
        expect: ctx.scope.runRefExpect,
      });
      validateArity(ctx.diag, fp, loc, nested.ref, nested.args, ctx.ast, ctx.refCtx);
    } else {
      const name = findJaiphInterpolation(nested.body);
      if (name !== null) ctx.diag.error(fp, loc.line, loc.col, "E_PARSE", jaiphInterpolationInScriptMessage(name));
      if (nested.lang && nested.body.trimStart().startsWith("#!")) {
        ctx.diag.error(
          fp,
          loc.line,
          loc.col,
          "E_PARSE",
          `interpreter tag "${nested.lang}" already sets the shebang — remove the manual "#!" line`,
        );
      }
    }
    validateArgVarRefs(ctx.diag, fp, loc, nested.args, ctx.knownVars, ctx.recoverBindings, ctx, nestedSlots);
    validateNestedCallArgs(nested.args, loc, ctx);
  }
}

export function validateArity(
  diag: Diagnostics,
  filePath: string,
  loc: { line: number; col: number },
  ref: string,
  args: Arg[] | undefined,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): void {
  const callee = lookupCalleeParams(ref, ast, refCtx);
  if (callee === undefined) return;
  const { params, optional } = callee;
  const required = params.filter((p) => !optional.has(p)).length;
  const argCount = args?.length ?? 0;
  // Trailing optional parameters (rule 2) may be left out, so the accepted range is
  // [required, params.length]. With no optional parameters the bounds collapse and
  // the message reads exactly as before (one expected count).
  if (argCount < required || argCount > params.length) {
    const expected = required === params.length ? `${params.length}` : `${required} to ${params.length}`;
    diag.error(
      filePath,
      loc.line,
      loc.col,
      "E_VALIDATE",
      `def "${ref}" expects ${expected} argument(s) (${params.join(", ") || "none"}), but got ${argCount}`,
    );
  }
}

/** The indices of `ref`'s optional parameters (optional slots), empty if unknown. */
export function calleeOptionalSlots(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): Set<number> {
  const callee = lookupCalleeParams(ref, ast, refCtx);
  if (callee === undefined) return new Set();
  const slots = new Set<number>();
  callee.params.forEach((p, i) => {
    if (callee.optional.has(p)) slots.add(i);
  });
  return slots;
}

function lookupCalleeParams(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): { params: string[]; optional: Set<string> } | undefined {
  // A defaulted parameter (`name: T = x`, parameter defaults) is an optional call
  // slot exactly like a `T?` one: the arity count treats it as not required and a
  // `T?` argument into its slot is accepted.
  const pick = (wf: { params: string[]; paramOptional?: string[]; paramDefaults?: Record<string, unknown> } | undefined) =>
    wf
      ? { params: wf.params, optional: new Set([...(wf.paramOptional ?? []), ...Object.keys(wf.paramDefaults ?? {})]) }
      : undefined;
  const parts = ref.split(".");
  if (parts.length === 1) {
    const name = parts[0];
    const nested = refCtx.localDefsByName?.get(name);
    if (nested) return pick(nested);
    return pick(ast.defs.find((w) => w.name === name));
  }
  if (parts.length === 2) {
    const [alias, name] = parts;
    const importedFile = refCtx.importsByAlias.get(alias);
    if (!importedFile) return undefined;
    const importedAst = refCtx.importedAstCache.get(importedFile);
    if (!importedAst) return undefined;
    return pick(importedAst.defs.find((w) => w.name === name));
  }
  return undefined;
}

// -- Misc small helpers -----------------------------------------------------

/** Resolve a named prompt's `PromptDef` (local or imported) for schema / param lookup. */
export function resolvePromptDef(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): {
  params: string[];
  paramTypes?: Record<string, TypeExpr>;
  paramDefaults?: Record<string, CoalesceDefault>;
  returns?: string;
  returnsRef?: TypeRef;
  modulePath: string;
} | undefined {
  const parts = ref.split(".");
  if (parts.length === 1) {
    const nested = refCtx.localPromptsByName?.get(parts[0]);
    if (nested) return { ...nested, modulePath: ast.filePath };
    const found = ast.prompts?.find((p) => p.name === parts[0]);
    return found ? { ...found, modulePath: ast.filePath } : undefined;
  }
  if (parts.length === 2) {
    const [alias, name] = parts;
    const importedFile = refCtx.importsByAlias.get(alias);
    if (!importedFile) return undefined;
    const importedAst = refCtx.importedAstCache.get(importedFile);
    const found = importedAst?.prompts?.find((p) => p.name === name);
    return found ? { ...found, modulePath: importedFile } : undefined;
  }
  return undefined;
}

/**
 * Resolve a module-level or imported script ref to its `returns` spec, for deep
 * field access / record typing at a call site. Covers both declared `script`s
 * and `import script` aliases. Nested (def-local) scripts are resolved by the
 * caller from lexical scope. `undefined` when the ref is not a module/imported
 * script.
 */
export function resolveScriptDef(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): { returns?: string; returnsRef?: TypeRef; modulePath: string } | undefined {
  const parts = ref.split(".");
  const pick = (mod: jaiphModule | undefined, name: string, modulePath: string) => {
    const s = mod?.scripts.find((x) => x.name === name);
    if (s) return { returns: s.returns, returnsRef: s.returnsRef, modulePath };
    const si = mod?.scriptImports?.find((x) => x.alias === name);
    if (si) return { returns: si.returns, returnsRef: si.returnsRef, modulePath };
    return undefined;
  };
  if (parts.length === 1) return pick(ast, parts[0]!, ast.filePath);
  if (parts.length === 2) {
    const importedFile = refCtx.importsByAlias.get(parts[0]!);
    if (!importedFile) return undefined;
    return pick(refCtx.importedAstCache.get(importedFile), parts[1]!, importedFile);
  }
  return undefined;
}

/**
 * Resolve a module-level or imported def ref to its declared return type and
 * owning module (typed-records 6/11), for a caller's `const c = typed()` record
 * binding. Nested (def-local) defs are resolved by the caller from lexical
 * scope. `undefined` when the ref is not a module/imported def.
 */
export function resolveDefReturnSpec(
  ref: string,
  ast: jaiphModule,
  refCtx: RefResolutionContext,
): { returnType?: TypeExpr; returnTypeOptional?: boolean; modulePath: string } | undefined {
  const parts = ref.split(".");
  const pick = (mod: jaiphModule | undefined, name: string, modulePath: string) => {
    const d = mod?.defs.find((x) => x.name === name);
    return d ? { returnType: d.returnType, returnTypeOptional: d.returnTypeOptional, modulePath } : undefined;
  };
  if (parts.length === 1) return pick(ast, parts[0]!, ast.filePath);
  if (parts.length === 2) {
    const importedFile = refCtx.importsByAlias.get(parts[0]!);
    if (!importedFile) return undefined;
    return pick(refCtx.importedAstCache.get(importedFile), parts[1]!, importedFile);
  }
  return undefined;
}

export function extractConstScriptName(rhs: string): string | undefined {
  const trimmed = rhs.trim();
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) return trimmed;
  const inner = stripDoubleQuotes(trimmed);
  const m = inner.match(/^\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}$/);
  return m?.[1];
}

export function promptBareIdentifier(raw: string): string | undefined {
  const m = raw.match(/^"\$\{([A-Za-z_][A-Za-z0-9_]*)\}"$/);
  return m?.[1];
}

export function parseSchemaFieldNames(rawSchema: string): string[] {
  return schemaFieldNames(rawSchema);
}

export function makeImportedKindLookup(
  ctx: ValidatorCtx,
): (alias: string, name: string) => RefTargetKind | undefined {
  return (alias, name) => {
    const importedFile = ctx.importsByAlias.get(alias);
    if (!importedFile) return undefined;
    const importedAst = ctx.importedAstCache.get(importedFile)!;
    return lookupKind(importedAst, name);
  };
}

export function makeSubEnv(
  ctx: ValidatorCtx,
  loc: { line: number; col: number },
): SubstitutionValidateEnv {
  return {
    filePath: ctx.ast.filePath,
    loc,
    localDefs: ctx.localDefs,
    localScripts: ctx.localScripts,
    importsByAlias: ctx.importsByAlias,
    lookupImported: (alias, name) => {
      const k = makeImportedKindLookup(ctx)(alias, name);
      return k === "def" || k === "script" ? k : undefined;
    },
  };
}
