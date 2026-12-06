// Indexing (`r.list[0]`) is not a grammar form. It is rejected in every
// orchestration string (`${…[…]}`) and every bare value / subject position,
// with one message — `indexing is not supported; iterate with for` — reported
// at the `${` / `[` column. A bash script body keeps `${arr[0]}` (bash syntax).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

const MSG = "indexing is not supported; iterate with for";

// Each case: the program, and the `line:col` the indexing error points at.
const CASES: { name: string; lineCol: string; src: string }[] = [
  // Item 1 — `${ident[…]}` / `${ident.field[…]}` inside an orchestration string.
  { name: "log string", lineCol: "2:12", src: 'export def main(r) {\n  log "idx=${r.list[0]}"\n}\n' },
  { name: "const string", lineCol: "2:18", src: 'export def main(r) {\n  const v = "idx=${r.list[0]}"\n  log v\n}\n' },
  { name: "prompt string", lineCol: "2:25", src: 'export def main(r) {\n  const v = prompt "idx=${r.list[0]}"\n  log v\n}\n' },
  { name: "return string", lineCol: "2:15", src: 'export def main(r) {\n  return "idx=${r.list[0]}"\n}\n' },
  {
    name: "send payload string",
    lineCol: "6:13",
    src: 'def sink(x) {\n  log x\n}\nchannel out -> sink\nexport def main(r) {\n  send "idx=${r.list[0]}" -> out\n}\n',
  },
  {
    name: "call-argument string",
    lineCol: "5:15",
    src: 'def helper(x) {\n  log x\n}\nexport def main(r) {\n  helper("idx=${r.list[0]}")\n}\n',
  },
  {
    name: "match-arm fail string",
    lineCol: "3:22",
    src: 'export def main(r) {\n  match r.status {\n    "a" => fail "idx=${r.list[0]}"\n    _ => fail "b"\n  }\n}\n',
  },
  // Item 2 — bare `r.list[0]` as a value or subject.
  { name: "const value (bare)", lineCol: "2:19", src: 'export def main(r) {\n  const v = r.list[0]\n  log v\n}\n' },
  { name: "return value (bare)", lineCol: "2:16", src: "export def main(r) {\n  return r.list[0]\n}\n" },
  {
    name: "call argument (bare)",
    lineCol: "5:16",
    src: "def helper(x) {\n  log x\n}\nexport def main(r) {\n  helper(r.list[0])\n}\n",
  },
  { name: "if subject (bare)", lineCol: "2:12", src: 'export def main(r) {\n  if r.list[0] == "x" {\n    log "y"\n  }\n}\n' },
  { name: "match subject (bare)", lineCol: "2:1", src: 'export def main(r) {\n  match r.list[0] {\n    _ => fail "y"\n  }\n}\n' },
];

for (const c of CASES) {
  test(`E_PARSE: indexing in ${c.name} is rejected at ${c.lineCol}`, () => {
    const root = mkdtempSync(join(tmpdir(), "jaiph-indexing-"));
    try {
      writeFileSync(join(root, "m.jh"), c.src);
      assert.throws(
        () => buildScripts(join(root, "m.jh"), join(root, "out")),
        new RegExp(`:${c.lineCol} E_PARSE ${MSG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("a bash script body keeps `${arr[0]}`: compiles and runs", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-indexing-script-"));
  const file = join(root, "s.jh");
  writeFileSync(
    file,
    [
      "script pick = '''",
      "  arr=(alpha beta gamma)",
      '  echo "${arr[0]}"',
      "'''",
      "export def main() {",
      "  const first = pick()",
      '  log "first=${first}"',
      "}",
      "",
    ].join("\n"),
  );
  // Compiles: no diagnostic.
  assert.doesNotThrow(() => buildScripts(file, join(root, "out")));

  // Runs: the bash array index resolves to the first element. Spawn the built
  // CLI so node:test's own stdout reporter is not intercepted.
  const cli = resolve(__dirname, "../cli.js");
  let res: ReturnType<typeof spawnSync>;
  try {
    res = spawnSync(process.execPath, [cli, "run", "--raw", file], { cwd: root, encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(res.status, 0);
  assert.match(`${res.stdout}${res.stderr}`, /first=alpha/);
});
