// The two editor commands over `findDefinition`: `jaiph definition` (one JSON
// line) and `jaiph lsp` (LSP framing on stdio: definition and formatting). The resolver's
// rules are covered by src/transpile/definition.test.ts; these pin the wire
// contracts the VS Code and Zed plugins depend on.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CLI = join(__dirname, "..", "..", "cli.js");
const SOURCE = "script build = 'echo'\ndef main() {\n  build()\n}\n";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "jaiph-definition-cli-")));
const file = join(dir, "main.jh");
writeFileSync(file, SOURCE);

function jaiph(args: string[], input = "") {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: dir, input, encoding: "utf8" });
}

test("jaiph definition prints the target as one JSON line", () => {
  const r = jaiph(["definition", "--workspace", dir, file, "3", "3"]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${JSON.stringify({ file, line: 1, col: 8 })}\n`);
});

test("jaiph definition prints null when nothing jumps", () => {
  const r = jaiph(["definition", "--workspace", dir, file, "2", "1"]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "null\n");
});

test("jaiph definition --stdin resolves the given buffer, not the file", () => {
  const r = jaiph(["definition", "--stdin", "--workspace", dir, file, "4", "3"], `\n${SOURCE}`);
  assert.equal(r.stdout, `${JSON.stringify({ file, line: 2, col: 8 })}\n`);
});

test("jaiph definition without a position is a usage error", () => {
  const r = jaiph(["definition", file]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^Usage: jaiph definition/);
});

function frame(message: object): string {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

function frames(stdout: string): Array<{ id: number; result?: unknown; error?: { code: number } }> {
  return stdout
    .split(/Content-Length: \d+\r\n\r\n/)
    .filter((s) => s !== "")
    .map((s) => JSON.parse(s));
}

test("jaiph lsp answers initialize, textDocument/definition, and shutdown; other methods are not found", () => {
  const uri = pathToFileURL(file).href;
  const input = [
    frame({ id: 1, method: "initialize", params: { capabilities: {} } }),
    frame({ method: "textDocument/didOpen", params: { textDocument: { uri, text: SOURCE } } }),
    frame({ id: 2, method: "textDocument/definition", params: { textDocument: { uri }, position: { line: 2, character: 2 } } }),
    frame({ id: 3, method: "textDocument/definition", params: { textDocument: { uri }, position: { line: 1, character: 0 } } }),
    frame({ id: 4, method: "textDocument/hover", params: { textDocument: { uri }, position: { line: 0, character: 0 } } }),
    frame({ id: 5, method: "shutdown" }),
    frame({ method: "exit" }),
  ].join("");
  const r = jaiph(["lsp"], input);
  assert.equal(r.status, 0);
  const pos = { line: 0, character: 7 };
  assert.deepEqual(frames(r.stdout), [
    { jsonrpc: "2.0", id: 1, result: { capabilities: { definitionProvider: true, documentFormattingProvider: true, textDocumentSync: 1 }, serverInfo: { name: "jaiph" } } },
    { jsonrpc: "2.0", id: 2, result: { uri, range: { start: pos, end: pos } } },
    { jsonrpc: "2.0", id: 3, result: null },
    { jsonrpc: "2.0", id: 4, error: { code: -32601, message: "method not found: textDocument/hover" } },
    { jsonrpc: "2.0", id: 5, result: null },
  ]);
});

test("jaiph lsp textDocument/formatting returns jaiph format's text for the open buffer", () => {
  const fixture = join(__dirname, "..", "..", "..", "..", "test-fixtures", "format-use");
  const input = readFileSync(join(fixture, "input.jh"), "utf8");
  const expected = readFileSync(join(fixture, "expected.jh"), "utf8");
  const uri = pathToFileURL(join(dir, "fmt.jh")).href;
  const lines = input.split("\n");
  const end = { line: lines.length - 1, character: lines[lines.length - 1]!.length };
  const r = jaiph(["lsp"], [
    frame({ method: "textDocument/didOpen", params: { textDocument: { uri, text: input } } }),
    frame({ id: 1, method: "textDocument/formatting", params: { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } } }),
    frame({ method: "textDocument/didChange", params: { textDocument: { uri }, contentChanges: [{ text: expected }] } }),
    frame({ id: 2, method: "textDocument/formatting", params: { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } } }),
    frame({ method: "textDocument/didChange", params: { textDocument: { uri }, contentChanges: [{ text: "script a use { K } = 'x'\n" }] } }),
    frame({ id: 3, method: "textDocument/formatting", params: { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } } }),
    frame({ id: 4, method: "shutdown" }),
    frame({ method: "exit" }),
  ].join(""));
  assert.equal(r.status, 0);
  const [one, two, three] = frames(r.stdout) as Array<{ result?: unknown; error?: { code: number; message: string } }>;
  assert.deepEqual(one!.result, [{ range: { start: { line: 0, character: 0 }, end }, newText: expected }]);
  assert.deepEqual(two!.result, [], "an already formatted buffer needs no edit");
  assert.equal(three!.error?.code, -32603);
  assert.match(three!.error!.message, /E_PARSE host keys go in an env block/);
});
