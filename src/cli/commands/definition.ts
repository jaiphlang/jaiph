// Editor commands over the one go-to-declaration resolver (`findDefinition`):
// `jaiph definition` answers one lookup (VS Code), `jaiph lsp` is a stdio
// language server that answers `textDocument/definition` and
// `textDocument/formatting` (the `jaiph format` result) and nothing else (Zed).

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findDefinition, type DefinitionTarget } from "../../transpiler";
import { detectWorkspaceRoot } from "../shared/paths";
import { hasHelpFlag } from "../shared/usage";
import { formatSource } from "./format";

const DEFINITION_USAGE =
  "Usage: jaiph definition [--stdin] [--workspace <dir>] <file.jh> <line> <col>\n\n" +
  "Print, as one JSON line, the declaration the name at <line>:<col> (1-based) resolves to:\n" +
  "{\"file\":\"/abs/path.jh\",\"line\":3,\"col\":5}, or null when there is nothing to jump to.\n\n" +
  "  --stdin            read the file's text from stdin (an editor's unsaved buffer)\n" +
  "  --workspace <dir>  workspace root for .jaiph/libs imports (default: auto-detect)\n" +
  "  -h, --help         show this help\n\n" +
  "Example:\n" +
  "  jaiph definition flow.jh 12 7\n";

const LSP_USAGE =
  "Usage: jaiph lsp\n\n" +
  "Language server on stdio (LSP framing). It answers textDocument/definition, with the same\n" +
  "resolver as jaiph definition, and textDocument/formatting, with the same output as jaiph\n" +
  "format. It reads open buffers from didOpen / didChange.\n";

function lookup(file: string, text: string, line: number, col: number, workspace?: string): DefinitionTarget | null {
  return findDefinition(file, text, line, col, workspace ?? detectWorkspaceRoot(dirname(file)));
}

export function runDefinition(args: string[]): number {
  if (hasHelpFlag(args)) {
    process.stdout.write(DEFINITION_USAGE);
    return 0;
  }
  let stdin = false;
  let workspace: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--stdin") stdin = true;
    else if (args[i] === "--workspace" && args[i + 1]) workspace = resolve(args[++i]!);
    else positional.push(args[i]!);
  }
  const [path, line, col] = positional;
  if (positional.length !== 3 || !/^[1-9]\d*$/.test(line!) || !/^[1-9]\d*$/.test(col!)) {
    process.stderr.write(DEFINITION_USAGE);
    return 1;
  }
  const file = resolve(path!);
  const text = readFileSync(stdin ? 0 : file, "utf8");
  process.stdout.write(`${JSON.stringify(lookup(file, text, Number(line), Number(col), workspace))}\n`);
  return 0;
}

interface LspMessage {
  id?: number | string | null;
  method?: string;
  params?: {
    textDocument?: { uri: string; text?: string };
    contentChanges?: Array<{ text: string }>;
    position?: { line: number; character: number };
    options?: { tabSize?: number };
  };
}

function send(message: object): void {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}

/** The result of one request; `undefined` means "method not found". */
function answer(msg: LspMessage, docs: Map<string, string>): unknown {
  if (msg.method === "initialize") {
    // Full-text sync feeds the open buffers to the definition lookup and the formatter.
    const capabilities = { definitionProvider: true, documentFormattingProvider: true, textDocumentSync: 1 };
    return { capabilities, serverInfo: { name: "jaiph" } };
  }
  if (msg.method === "shutdown") return null;
  if (msg.method !== "textDocument/definition" && msg.method !== "textDocument/formatting") return undefined;
  const { textDocument, position, options } = msg.params ?? {};
  if (!textDocument) return null;
  const file = fileURLToPath(textDocument.uri);
  const text = docs.get(textDocument.uri) ?? readFileSync(file, "utf8");
  if (msg.method === "textDocument/formatting") {
    // One edit replacing the whole buffer; a parse error is the request's error.
    const formatted = formatSource(text, file, options?.tabSize ?? 2);
    if (formatted === text) return [];
    const lines = text.split("\n");
    const end = { line: lines.length - 1, character: lines[lines.length - 1]!.length };
    return [{ range: { start: { line: 0, character: 0 }, end }, newText: formatted }];
  }
  if (!position) return null;
  const t = lookup(file, text, position.line + 1, position.character + 1);
  if (!t) return null;
  const pos = { line: t.line - 1, character: t.col - 1 };
  return { uri: pathToFileURL(t.file).href, range: { start: pos, end: pos } };
}

/** Track open buffers; reply to requests. Returns an exit code on `exit`. */
function handle(msg: LspMessage, docs: Map<string, string>, state: { shutdown: boolean }): number | undefined {
  const uri = msg.params?.textDocument?.uri;
  if (msg.method === "exit") return state.shutdown ? 0 : 1;
  if (msg.method === "shutdown") state.shutdown = true;
  if (msg.method === "textDocument/didOpen" && uri) docs.set(uri, msg.params!.textDocument!.text ?? "");
  if (msg.method === "textDocument/didChange" && uri) {
    const changes = msg.params!.contentChanges ?? [];
    if (changes.length > 0) docs.set(uri, changes[changes.length - 1]!.text);
  }
  if (msg.method === "textDocument/didClose" && uri) docs.delete(uri);
  if (msg.id === undefined || msg.id === null || !msg.method) return undefined;
  try {
    const result = answer(msg, docs);
    if (result === undefined) send({ id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
    else send({ id: msg.id, result });
  } catch (err) {
    send({ id: msg.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } });
  }
  return undefined;
}

export function runLsp(args: string[]): Promise<number> {
  if (hasHelpFlag(args)) {
    process.stdout.write(LSP_USAGE);
    return Promise.resolve(0);
  }
  const docs = new Map<string, string>();
  const state = { shutdown: false };
  let buf = Buffer.alloc(0);
  return new Promise((done) => {
    process.stdin.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep === -1) return;
        const len = /content-length:\s*(\d+)/i.exec(buf.subarray(0, sep).toString("ascii"));
        const start = sep + 4;
        if (len && buf.length < start + Number(len[1])) return;
        const end = len ? start + Number(len[1]) : start;
        const body = buf.subarray(start, end).toString("utf8");
        buf = buf.subarray(end);
        let msg: LspMessage;
        try {
          msg = JSON.parse(body) as LspMessage;
        } catch {
          send({ id: null, error: { code: -32700, message: "parse error" } });
          continue;
        }
        const code = handle(msg, docs, state);
        if (code !== undefined) done(code);
      }
    });
    process.stdin.on("end", () => done(0));
  });
}
