// Go to declaration and formatting in Zed: the extension (src/lib.rs) starts `jaiph lsp`.
// This test speaks LSP to that server over stdio, as Zed does, without
// launching Zed. It asserts the shared cases in test-fixtures/definition (also
// asserted by the compiler's resolver test and the VS Code provider test).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, "..");
const repoRoot = path.resolve(pluginRoot, "..", "..");
const cli = path.join(repoRoot, "dist", "src", "cli.js");
const fixture = path.join(repoRoot, "test-fixtures", "definition");
const cases = JSON.parse(fs.readFileSync(path.join(fixture, "cases.json"), "utf8"));

let server;
let root;
let mainUri;
let nextId = 1;
let buffer = Buffer.alloc(0);
const pending = new Map();

function send(message) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  server.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function request(method, params) {
  const id = nextId++;
  send({ id, method, params });
  return new Promise((resolve) => pending.set(id, resolve));
}

function onData(chunk) {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const sep = buffer.indexOf("\r\n\r\n");
    if (sep === -1) return;
    const len = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, sep).toString())[1]);
    if (buffer.length < sep + 4 + len) return;
    const msg = JSON.parse(buffer.subarray(sep + 4, sep + 4 + len).toString());
    buffer = buffer.subarray(sep + 4 + len);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
}

before(async () => {
  assert.ok(fs.existsSync(cli), `built CLI not found at ${cli}; run \`npm run build\` at the repo root first`);
  // The workspace marker is .jaiph/; the fixture keeps its library under libs/.
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jaiph-zed-definition-")));
  fs.cpSync(fixture, root, { recursive: true });
  fs.mkdirSync(path.join(root, ".jaiph"));
  fs.renameSync(path.join(root, "libs"), path.join(root, ".jaiph", "libs"));
  const main = path.join(root, "main.jh");
  mainUri = pathToFileURL(main).href;
  server = spawn(process.execPath, [cli, "lsp"], { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
  server.stdout.on("data", onData);
  const init = await request("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: {} });
  assert.deepEqual(init.result.capabilities, { definitionProvider: true, documentFormattingProvider: true, textDocumentSync: 1 });
  send({ method: "initialized", params: {} });
  send({
    method: "textDocument/didOpen",
    params: { textDocument: { uri: mainUri, languageId: "jaiph", version: 1, text: fs.readFileSync(main, "utf8") } },
  });
});

after(async () => {
  const res = await request("shutdown", null);
  assert.equal(res.result, null);
  const exited = new Promise((resolve) => server.on("exit", resolve));
  send({ method: "exit" });
  assert.equal(await exited, 0);
});

for (const c of cases) {
  test(`textDocument/definition: ${c.name}`, async () => {
    const res = await request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: { line: c.line - 1, character: c.col - 1 },
    });
    assert.equal(res.error, undefined);
    if (!c.target) {
      assert.equal(res.result, null);
      return;
    }
    const pos = { line: c.target.line - 1, character: c.target.col - 1 };
    assert.deepEqual(res.result, {
      uri: pathToFileURL(path.join(root, c.target.file)).href,
      range: { start: pos, end: pos },
    });
  });
}

test("didChange: definition follows the unsaved buffer", async () => {
  const text = `# unsaved line\n${fs.readFileSync(path.join(root, "main.jh"), "utf8")}`;
  send({ method: "textDocument/didChange", params: { textDocument: { uri: mainUri, version: 2 }, contentChanges: [{ text }] } });
  const c = cases.find((x) => x.name === "script call");
  const res = await request("textDocument/definition", {
    textDocument: { uri: mainUri },
    position: { line: c.line, character: c.col - 1 },
  });
  assert.deepEqual(res.result.range.start, { line: c.target.line, character: c.target.col - 1 });
});

test("the server answers nothing but definition and formatting", async () => {
  const res = await request("textDocument/hover", { textDocument: { uri: mainUri }, position: { line: 0, character: 0 } });
  assert.equal(res.error.code, -32601);
});

// Zed's formatter: with `formatter: "auto"` (Zed's default) Zed formats a buffer
// through the language server, so `jaiph lsp` answers textDocument/formatting
// with the text `jaiph format` writes for the same file.
test("textDocument/formatting applies the same result as jaiph format", async () => {
  const formatFixture = path.join(repoRoot, "test-fixtures", "format-use");
  const input = fs.readFileSync(path.join(formatFixture, "input.jh"), "utf8");
  const file = path.join(root, "fmt.jh");
  fs.writeFileSync(file, input);
  const uri = pathToFileURL(file).href;
  send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "jaiph", version: 1, text: input } } });
  const res = await request("textDocument/formatting", { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } });
  assert.equal(res.error, undefined);
  assert.equal(res.result.length, 1);
  assert.deepEqual(res.result[0].range.start, { line: 0, character: 0 });
  execFileSync(process.execPath, [cli, "format", file]);
  assert.equal(res.result[0].newText, fs.readFileSync(file, "utf8"));
  assert.equal(res.result[0].newText, fs.readFileSync(path.join(formatFixture, "expected.jh"), "utf8"));
});

test("extension.toml registers the language server and lib.rs starts `jaiph lsp`", () => {
  const toml = fs.readFileSync(path.join(pluginRoot, "extension.toml"), "utf8");
  assert.match(toml, /\[language_servers\.jaiph\][^[]*languages = \["Jaiph"\]/);
  const lib = fs.readFileSync(path.join(pluginRoot, "src", "lib.rs"), "utf8");
  assert.match(lib, /fn language_server_command/);
  assert.match(lib, /\.which\("jaiph"\)/);
  assert.match(lib, /args: vec!\["lsp"\.to_string\(\)\]/);
});
