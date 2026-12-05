import { jaiphError } from "../errors";
import { parseReturnsSchema } from "../prompt-schema";

/**
 * Compile-time validation for `prompt ... returns "{ ... }"`. The schema grammar
 * lives in the shared leaf `src/prompt-schema.ts`; a parse failure carries the
 * Jaiph error code to raise (legacy flat-schema failures keep `E_SCHEMA`; the
 * enum / array grammar failures are `E_PARSE`) and a message that says what to
 * change.
 */
export function validatePromptReturnsSchema(
  rawSchema: string,
  filePath: string,
  line: number,
  col: number,
): void {
  const parsed = parseReturnsSchema(rawSchema);
  if (!parsed.ok) {
    throw jaiphError(filePath, line, col, parsed.code, parsed.message);
  }
}

/**
 * Validate that a prompt's optional returns (a `"{ … }"` schema or a `<TypeName>`
 * reference) is bound to a capture; a string schema is also checked for shape.
 * The `returnsRef` name resolution happens in `validate-expr` / `validate-types`.
 */
export function validatePromptStepReturns(
  prompt: { returns?: string; returnsRef?: { name: string }; loc: { line: number; col: number } },
  captureName: string | undefined,
  filePath: string,
): void {
  if (prompt.returns !== undefined || prompt.returnsRef !== undefined) {
    if (!captureName) {
      throw jaiphError(
        filePath,
        prompt.loc.line,
        prompt.loc.col,
        "E_PARSE",
        'prompt with "returns" schema must capture to a variable (e.g. const result = prompt "..." returns "{ ... }")',
      );
    }
  }
  if (prompt.returns !== undefined) {
    validatePromptReturnsSchema(prompt.returns, filePath, prompt.loc.line, prompt.loc.col);
  }
}
