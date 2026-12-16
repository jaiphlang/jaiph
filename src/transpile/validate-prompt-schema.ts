import { jaiphError } from "../errors";

/**
 * A prompt with a `returns` type must bind its answer to a capture. The type
 * itself is resolved and checked in `validate-expr` / `validate-types`.
 */
export function validatePromptStepReturns(
  prompt: { returns?: unknown; loc: { line: number; col: number } },
  captureName: string | undefined,
  filePath: string,
): void {
  if (prompt.returns !== undefined && !captureName) {
    throw jaiphError(
      filePath,
      prompt.loc.line,
      prompt.loc.col,
      "E_PARSE",
      'prompt with "returns" schema must capture to a variable (e.g. const result = prompt "..." returns { ... })',
    );
  }
}
