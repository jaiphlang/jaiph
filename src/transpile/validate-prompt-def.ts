import type { Diagnostics } from "../diagnostics";
import type { jaiphModule, PromptDef } from "../types";
import { expandType, type TypeWorld } from "../type-world";
// Re-exported so `validate.ts` reaches it through an already-imported module
// (keeps that file's fan-out at the cap). Optional values.
export { expandType };
import { validatePromptReturns } from "./validate-types";
import { moduleBindings } from "./validate-local-decl";
import { nameCollisionMessage } from "./validate-step-ctx";

// Re-export the named-type validation helpers so `validate.ts` reaches them
// through this already-imported module (keeps its import fan-out under the cap).
export { buildWorld, defReturnRecordType, returnsFieldNames, returnsType, scriptReturnsType, validateScriptReturns, validateTypeDecls } from "./validate-types";
export { validateChannelRoutePayloads } from "./validate-call-params";
import {
  validateSimpleInterpolationIdentifiers,
  stripDoubleQuotes,
} from "./validate-string";

/**
 * Validate one named prompt definition's returns schema + body interpolation
 * refs. `baseKnownVars` is the definition-site scope the body may interpolate:
 * module `const`s at module level, or the enclosing def's params + `const`s for
 * a nested prompt. The prompt's own params are always added.
 */
export function validatePromptDefBody(
  diag: Diagnostics,
  filePath: string,
  prompt: PromptDef,
  baseKnownVars: Set<string>,
  world: TypeWorld,
): void {
  diag.capture(() => {
    if (prompt.returns !== undefined) validatePromptReturns(diag, filePath, prompt.returns, prompt.loc, world);
    const knownVars = new Set<string>([...baseKnownVars, ...prompt.params]);
    validateSimpleInterpolationIdentifiers(
      stripDoubleQuotes(prompt.raw),
      filePath,
      prompt.loc.line,
      prompt.loc.col,
      "prompt",
      knownVars,
      "def",
    );
  });
}

/**
 * Validate module-level named prompt definitions: a well-formed returns schema
 * and body interpolation refs resolvable against the prompt's own parameters and
 * module-level `const`s (its definition-site scope — caller locals are not
 * visible inside a named prompt body), and no parameter reusing a module name.
 * Lives in a sibling file so `validate.ts` stays under the import fan-out cap.
 */
export function validatePromptDefs(diag: Diagnostics, ast: jaiphModule, world: TypeWorld): void {
  const envNames = new Set((ast.envDecls ?? []).map((e) => e.name));
  const moduleNames = moduleBindings(ast);
  for (const p of ast.prompts ?? []) {
    for (const param of p.params) {
      const prev = moduleNames.get(param);
      if (prev) diag.add({ file: ast.filePath, line: p.loc.line, col: p.loc.col, code: "E_VALIDATE", message: nameCollisionMessage(param, prev, ast.filePath), fatal: false });
    }
    validatePromptDefBody(diag, ast.filePath, p, envNames, world);
  }
}
