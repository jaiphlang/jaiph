import { test, before } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { provideDefinition } from "../src/definition";

// Calls the definition provider against the REAL monorepo `jaiph definition`
// with the shared fixture and cases (test-fixtures/definition, also asserted
// by the compiler's resolver test and the Zed language-server test).
const PLUGIN_ROOT = path.join(__dirname, "..", "..");
const REPO_ROOT = path.join(PLUGIN_ROOT, "..", "..");
const CLI = path.join(REPO_ROOT, "dist", "src", "cli.js");
const FIXTURE = path.join(REPO_ROOT, "test-fixtures", "definition");

interface Case {
  name: string;
  line: number;
  col: number;
  target: { file: string; line: number; col: number } | null;
}

const CASES = JSON.parse(fs.readFileSync(path.join(FIXTURE, "cases.json"), "utf8")) as Case[];
let shim: string;
let root: string;
let main: string;

before(() => {
  assert.ok(fs.existsSync(CLI), `built CLI not found at ${CLI}; run \`npm run build\` at the repo root first`);
  shim = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jaiph-shim-")), "jaiph");
  fs.writeFileSync(shim, `#!/usr/bin/env node\nrequire(${JSON.stringify(CLI)}).runCli(process.argv);\n`);
  fs.chmodSync(shim, 0o755);
  // The workspace marker is .jaiph/; the fixture keeps its library under libs/.
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jaiph-definition-")));
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.mkdirSync(path.join(root, ".jaiph"));
  fs.renameSync(path.join(root, "libs"), path.join(root, ".jaiph", "libs"));
  main = path.join(root, "main.jh");
});

function document(text: string) {
  return { uri: { fsPath: main }, getText: () => text };
}

for (const c of CASES) {
  test(`definition provider: ${c.name}`, async () => {
    const got = await provideDefinition(
      document(fs.readFileSync(main, "utf8")),
      { line: c.line - 1, character: c.col - 1 },
      { compilerPath: shim, usingDefaultPath: true, cwd: root },
    );
    const expected = c.target && { file: path.join(root, c.target.file), line: c.target.line - 1, character: c.target.col - 1 };
    assert.deepEqual(got, expected);
  });
}

test("definition provider resolves the unsaved buffer, not the file on disk", async () => {
  const c = CASES.find((x) => x.name === "script call")!;
  const got = await provideDefinition(
    document(`# unsaved line\n${fs.readFileSync(main, "utf8")}`),
    { line: c.line, character: c.col - 1 },
    { compilerPath: shim, usingDefaultPath: true, cwd: root },
  );
  assert.deepEqual(got, { file: main, line: c.target!.line, character: c.target!.col - 1 });
});

test("definition provider reports a missing compiler and does not jump", async () => {
  let message = "";
  const got = await provideDefinition(
    document(""),
    { line: 0, character: 0 },
    { compilerPath: "jaiph-does-not-exist-xyz", usingDefaultPath: true, onConfigError: (m) => (message = m) },
  );
  assert.equal(got, null);
  assert.match(message, /not found on PATH/);
});
