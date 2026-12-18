import * as vscode from "vscode";
import { runFormat } from "./compile";

export class JaiphFormattingProvider implements vscode.DocumentFormattingEditProvider {
  async provideDocumentFormattingEdits(
    document: vscode.TextDocument,
    options: vscode.FormattingOptions,
  ): Promise<vscode.TextEdit[]> {
    const config = vscode.workspace.getConfiguration("jaiph");
    const compilerPath = config.get<string>("compilerPath", "jaiph");
    const usingDefaultPath = !config.inspect<string>("compilerPath")?.globalValue
      && !config.inspect<string>("compilerPath")?.workspaceValue
      && !config.inspect<string>("compilerPath")?.workspaceFolderValue;
    const result = await runFormat({
      compilerPath,
      filePath: document.uri.fsPath,
      cwd: vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath,
      usingDefaultPath,
      tabSize: options.tabSize,
    });
    if (result.kind !== "ok") {
      if (result.message) vscode.window.showErrorMessage(result.kind === "error" ? `Jaiph format: ${result.message}` : result.message);
      return [];
    }
    // jaiph format writes in place; replace the buffer with the file's new text.
    if (result.text === document.getText()) return [];
    const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
    return [vscode.TextEdit.replace(fullRange, result.text)];
  }
}
