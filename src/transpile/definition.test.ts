// Go to declaration (`findDefinition`): the declaration a name at a cursor
// resolves to, across the same file, imports (relative and `.jaiph/libs`), and
// `import script`, and the spots that must not jump.

import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findDefinition } from "../transpiler";

// The shared fixture: plugins/vscode and plugins/zed assert the same
// cases.json locations through `jaiph definition` and `jaiph lsp`.
const FIXTURE = join(__dirname, "..", "..", "..", "test-fixtures", "definition");

interface Case {
  name: string;
  line: number;
  col: number;
  target: { file: string; line: number; col: number } | null;
}

/** Copy the fixture into a temp workspace; `libs/` becomes `.jaiph/libs/`. */
function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "jaiph-definition-")));
  cpSync(FIXTURE, root, { recursive: true });
  mkdirSync(join(root, ".jaiph"));
  renameSync(join(root, "libs"), join(root, ".jaiph", "libs"));
  return root;
}

const root = workspace();
const ws = {
  main: join(root, "main.jh"),
  lib: join(root, "lib.jh"),
  tools: join(root, ".jaiph", "libs", "acme", "tools.jh"),
  gh: join(root, "gh.sh"),
};
const MAIN = readFileSync(ws.main, "utf8");
const CASES = JSON.parse(readFileSync(join(FIXTURE, "cases.json"), "utf8")) as Case[];

/** Resolve at the `nth` occurrence of `needle` on 1-based `line`, `skip` characters in. */
function jump(line: number, needle: string, skip = 0, nth = 0) {
  const text = MAIN.split("\n")[line - 1]!;
  let col = -1;
  for (let k = 0; k <= nth; k += 1) col = text.indexOf(needle, col + 1);
  assert.ok(col >= 0, `"${needle}" not on line ${line}`);
  return findDefinition(ws.main, MAIN, line, col + 1 + skip, root);
}

for (const c of CASES) {
  test(`shared case: ${c.name}`, () => {
    const expected = c.target && { ...c.target, file: join(root, c.target.file) };
    assert.deepEqual(findDefinition(ws.main, MAIN, c.line, c.col, root), expected);
  });
}

const inMain = (line: number, col: number) => ({ file: ws.main, line, col });

test("a script call jumps to the script", () => {
  assert.deepEqual(jump(24, "build"), inMain(9, 8));
});

test("a named prompt call jumps to the prompt", () => {
  assert.deepEqual(jump(25, "summarize", 3), inMain(10, 8));
});

test("a def call jumps to the def", () => {
  assert.deepEqual(jump(26, "helper"), inMain(13, 5));
});

test("${db.host} and PGHOST: db.host land on const db; the field does not jump", () => {
  assert.deepEqual(jump(14, "db"), inMain(8, 7));
  assert.deepEqual(jump(12, "db.host"), inMain(8, 7));
  assert.deepEqual(jump(12, "db.name", 1), inMain(8, 7));
  assert.equal(jump(14, "host"), null);
});

test("a returns Review type and a parameter type jump to the type", () => {
  assert.deepEqual(jump(10, "Review"), inMain(7, 6));
  assert.deepEqual(jump(13, "Review"), inMain(7, 6));
});

test("an import path opens the file: relative and .jaiph/libs", () => {
  assert.deepEqual(jump(1, "./lib"), { file: ws.lib, line: 1, col: 1 });
  assert.deepEqual(jump(2, "acme"), { file: ws.tools, line: 1, col: 1 });
});

test("an import script path and a use of its alias open the script file", () => {
  const script = { file: ws.gh, line: 1, col: 1 };
  assert.deepEqual(jump(3, "gh.sh"), script);
  assert.deepEqual(jump(27, "gh"), script);
});

test("alias.name opens an exported def and an exported type", () => {
  assert.deepEqual(jump(32, "check"), { file: ws.lib, line: 3, col: 12 });
  assert.deepEqual(jump(17, "Report"), { file: ws.lib, line: 1, col: 13 });
  assert.deepEqual(jump(28, "ping"), { file: ws.tools, line: 1, col: 12 });
});

test("a bare module alias opens the imported file", () => {
  assert.deepEqual(jump(32, "lib"), { file: ws.lib, line: 1, col: 1 });
});

test("a parameter jumps to its binding", () => {
  assert.deepEqual(jump(14, "task"), inMain(13, 12));
  assert.deepEqual(jump(15, "task"), inMain(13, 12));
  assert.deepEqual(jump(10, "text", 0, 1), inMain(10, 18));
});

test("a local const, nested script, nested prompt, and nested def jump to that binding", () => {
  assert.deepEqual(jump(29, "local"), inMain(23, 9));
  assert.deepEqual(jump(21, "inner"), inMain(18, 10));
  assert.deepEqual(jump(29, "ask"), inMain(19, 10));
  assert.deepEqual(jump(30, "sub"), inMain(20, 7));
  assert.deepEqual(jump(19, "q", 0, 1), inMain(19, 14));
});

test("a click on a declaration's own name stays there", () => {
  assert.deepEqual(jump(9, "build"), inMain(9, 8));
  assert.deepEqual(jump(8, "db"), inMain(8, 7));
  assert.deepEqual(jump(1, "lib", 0, 1), inMain(1, 19));
});

test("a missing import does not jump", () => {
  assert.equal(jump(4, "missing"), null);
  assert.equal(jump(31, "gone"), null);
});

test("alias.const does not jump: a const is not exported", () => {
  assert.equal(jump(31, "secret"), null);
});

test("env keys do not jump: use KEY, env { KEY }, host.KEY, ${host.KEY}", () => {
  assert.equal(jump(11, "GITHUB_TOKEN"), null);
  assert.equal(jump(12, "GITHUB_TOKEN"), null);
  assert.equal(jump(12, "PGHOST"), null);
  assert.equal(jump(12, "host.GH"), null);
  assert.equal(jump(12, "GH"), null);
  assert.equal(jump(12, "host.URL"), null);
  assert.equal(jump(12, "URL}"), null);
});

test("comments, script bodies, keywords, and prompt text do not jump", () => {
  assert.equal(jump(6, "build"), null);
  assert.equal(jump(18, "inner", 0, 1), null);
  assert.equal(jump(13, "def"), null);
  assert.equal(jump(25, "prompt"), null);
  assert.equal(jump(10, "Summarize"), null);
});

test("an env key named like a const still does not jump", () => {
  const src = 'const GITHUB_TOKEN = "x"\nscript a use GITHUB_TOKEN = \'echo\'\nscript b env { GITHUB_TOKEN } = \'echo\'\n';
  assert.equal(findDefinition(ws.main, src, 2, 15), null);
  assert.equal(findDefinition(ws.main, src, 3, 18), null);
});

test("a source that does not lex yields no location", () => {
  assert.equal(findDefinition(ws.main, 'def main() {\n  log "open\n}\n', 2, 3), null);
});
