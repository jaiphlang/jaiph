// Drift guard: the grammar must parse every real Jaiph program the repo ships
// without producing ERROR or MISSING nodes. If the compiler gains syntax that
// the grammar has not learned yet, `tree-sitter parse` emits ERROR nodes and
// this test fails — so the grammar can't silently fall behind the language.
//
// Covered corpora: every e2e/*.jh and examples/*.jh module, plus the VS Code
// plugin's `current.jh` fixture. Skips with a clear message when the
// tree-sitter CLI isn't available (it is a devDependency of this package).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GRAMMAR_DIR = path.join(HERE, "..");
const REPO_ROOT = path.join(GRAMMAR_DIR, "..", "..");
const TS = path.join(GRAMMAR_DIR, "node_modules", ".bin", "tree-sitter");
const CLI_AVAILABLE = fs.existsSync(TS);

function jhFiles(dir) {
  const abs = path.join(REPO_ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs)
    .filter((f) => f.endsWith(".jh"))
    .map((f) => path.join(abs, f));
}

const FILES = [
  ...jhFiles("e2e"),
  ...jhFiles("examples"),
  path.join(REPO_ROOT, "plugins", "vscode", "test", "fixtures", "current.jh"),
];

before(() => {
  if (CLI_AVAILABLE) execFileSync(TS, ["generate"], { cwd: GRAMMAR_DIR });
});

test("grammar parses every shipped .jh with no ERROR or MISSING nodes", { skip: CLI_AVAILABLE ? false : "tree-sitter CLI not installed" }, () => {
  const broken = [];
  for (const file of FILES) {
    // `tree-sitter parse -q` prints `(ERROR …)` / `(MISSING …)` lines and exits
    // non-zero when the tree has errors; execFileSync throws there, but the
    // partial output is still on the thrown error's `stdout`.
    let out = "";
    try {
      out = execFileSync(TS, ["parse", "-q", file], { cwd: GRAMMAR_DIR, encoding: "utf8" });
    } catch (err) {
      out = `${err.stdout ?? ""}${err.stderr ?? ""}`;
    }
    if (/\b(ERROR|MISSING)\b/.test(out)) {
      broken.push(`${path.relative(REPO_ROOT, file)}: ${out.match(/\((ERROR|MISSING)[^\n]*/)?.[0] ?? "error"}`);
    }
  }
  assert.equal(
    broken.length,
    0,
    `grammar produced ERROR/MISSING nodes; teach grammar.js the new syntax:\n${broken.join("\n")}`,
  );
});
