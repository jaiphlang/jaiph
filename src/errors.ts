/**
 * Every diagnostic code in use across `src/`. This is the single central list
 * the audit (2026-11-15) asked for: `jaiph-errors.test.ts` asserts that every
 * `E_*` string literal under `src/` (outside tests) is a member, so adding a new
 * code requires registering it here. Grouped only for reading; order is not
 * significant.
 */
export const DIAGNOSTIC_CODES = [
  // parse / validate / transpile
  "E_PARSE",
  "E_VALIDATE",
  "E_SCHEMA",
  "E_COMPILE",
  "E_IMPORT_NOT_FOUND",
  // CLI / config / env
  "E_BAD_ARGS",
  "E_ENV_MISSING",
  "E_ENV_INVALID",
  "E_ENV_RESERVED",
  "E_AGENT_CREDENTIALS",
  // serve HTTP responses
  "E_INTERNAL",
  "E_NOT_FOUND",
  "E_FORBIDDEN",
  "E_FORBIDDEN_HOST",
  "E_FORBIDDEN_ORIGIN",
  "E_UNAUTHORIZED",
  "E_METHOD_NOT_ALLOWED",
  "E_UNSUPPORTED_MEDIA_TYPE",
  "E_BODY_TOO_LARGE",
  "E_ARGV_TOO_LARGE",
  "E_ARTIFACT_TOO_LARGE",
  "E_TOO_MANY_RUNS",
  "E_IDEMPOTENCY_CONFLICT",
  "E_RUN_TERMINAL",
  "E_RUN_ACTIVE",
  "E_AUTH_UNAVAILABLE",
  "E_TOKEN_EXPIRED",
  "E_TOKEN_INVALID",
  "E_TAMPERED",
] as const;

/** String-literal union of every code in {@link DIAGNOSTIC_CODES}. */
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

/**
 * A compile/validate error that carries its location and code as typed fields
 * instead of only inside the formatted message. `message` is byte-identical to
 * the string the old `jaiphError` produced, so CLI output is unchanged; the
 * fields let `diagnosticFromThrown` recover `file/line/col/code` without parsing.
 */
export class JaiphError extends Error {
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly code: DiagnosticCode;

  constructor(
    file: string,
    line: number,
    col: number,
    code: DiagnosticCode,
    message: string,
  ) {
    super(`${file}:${line}:${col} ${code} ${message}`);
    this.name = "JaiphError";
    this.file = file;
    this.line = line;
    this.col = col;
    this.code = code;
  }
}

export function jaiphError(
  filePath: string,
  line: number,
  col: number,
  code: DiagnosticCode,
  message: string,
): JaiphError {
  return new JaiphError(filePath, line, col, code, message);
}

/** Message text of an unknown thrown value: `.message` for Errors, `String()` otherwise. */
export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
