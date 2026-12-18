import { execFile } from "child_process";
import { isMissingBinaryError, missingBinaryMessage } from "./compile";

// The Jaiph CLI contract this provider depends on:
//   `jaiph definition --stdin <file> <line> <col>` reads the buffer text from
//   stdin and prints one JSON line: {"file","line","col"} (1-based) or null.
// The resolution itself lives in the compiler (one resolver for every editor);
// this file only adapts positions. test/definition.test.ts runs the real CLI.
export interface DefinitionLocation {
  file: string;
  /** 0-based, like vscode.Position. */
  line: number;
  character: number;
}

/** The parts of vscode.TextDocument / vscode.Position the provider reads. */
export interface DefinitionDocument {
  uri: { fsPath: string };
  getText(): string;
}

export interface DefinitionPosition {
  line: number;
  character: number;
}

export interface DefinitionSettings {
  compilerPath: string;
  usingDefaultPath: boolean;
  cwd?: string;
  timeoutMs?: number;
  /** Called with a user-facing message when the compiler cannot be launched. */
  onConfigError?: (message: string) => void;
}

/** Ask `jaiph definition` where the name at `position` is declared; null when nothing to jump to. */
export function provideDefinition(
  document: DefinitionDocument,
  position: DefinitionPosition,
  settings: DefinitionSettings,
): Promise<DefinitionLocation | null> {
  const { compilerPath, usingDefaultPath, cwd, timeoutMs = 15_000, onConfigError } = settings;
  const args = ["definition", "--stdin", document.uri.fsPath, String(position.line + 1), String(position.character + 1)];
  return new Promise((resolve) => {
    const child = execFile(compilerPath, args, { cwd, timeout: timeoutMs }, (error, stdout) => {
      if (isMissingBinaryError(error)) {
        onConfigError?.(missingBinaryMessage(compilerPath, usingDefaultPath));
        resolve(null);
        return;
      }
      try {
        const t = JSON.parse(stdout.trim()) as { file: string; line: number; col: number } | null;
        resolve(t ? { file: t.file, line: t.line - 1, character: t.col - 1 } : null);
      } catch {
        resolve(null);
      }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(document.getText());
  });
}
