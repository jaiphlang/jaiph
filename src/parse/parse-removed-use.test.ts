// The flat `use KEY …` clause is gone: `env { KEY }` is the only host-key
// clause. Every place `use` used to sit (script, exported fenced script,
// import script, module and nested named prompt) is E_PARSE at `use`, with the
// migration in the message. `use` is no longer a keyword.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";

const MESSAGE = /E_PARSE host keys go in an env block: env \{ KEY \}/;

function assertParseAt(src: string, line: number, col: number): void {
  assert.throws(() => parsejaiph(src, "test.jh"), (err: Error) => {
    assert.match(err.message, MESSAGE);
    assert.ok(err.message.startsWith(`test.jh:${line}:${col} `), err.message);
    return true;
  });
}

test("use KEY on a script, an exported fenced script, and an import script is E_PARSE at use", () => {
  assertParseAt("script release use GITHUB_TOKEN = 'gh release create'", 1, 16);
  assertParseAt(["export script aaa use GITHUB_TOKEN NPM_TOKEN = '''", "gh pr list", "'''"].join("\n"), 1, 19);
  assertParseAt('import script "./gh.sh" as gh use GITHUB_TOKEN', 1, 31);
  assertParseAt('import script "./gh.sh" as gh use GITHUB_TOKEN returns { ok: boolean }', 1, 31);
});

test("use KEY on a module and a nested named prompt is E_PARSE at use", () => {
  assertParseAt('prompt analyze(log) use GITHUB_TOKEN = "Look at ${log}"', 1, 21);
  assertParseAt(['export def main() {', '  prompt analyze(log) use GITHUB_TOKEN = "${log}"', "}"].join("\n"), 2, 23);
  assertParseAt(['export def main() {', "  script shout use K = 'echo x'", "}"].join("\n"), 2, 16);
});

test("use { KEY } is E_PARSE at use too", () => {
  assertParseAt("script a use { KEY } = 'x'", 1, 10);
  assertParseAt('prompt p(x) use { KEY } = "${x}"', 1, 13);
});

test("env { KEY } is the clause; use is an ordinary name", () => {
  const mod = parsejaiph(
    [
      'import script "./gh.sh" as gh env { GITHUB_TOKEN }',
      "script release env { GITHUB_TOKEN } = 'gh release create'",
      'prompt analyze(log) env { GITHUB_TOKEN } = "Look at ${log}"',
      "script use = 'echo x'",
    ].join("\n"),
    "test.jh",
  );
  assert.deepEqual(mod.scriptImports![0]!.env!.map((e) => e.name), ["GITHUB_TOKEN"]);
  assert.deepEqual(mod.scripts[0]!.env!.map((e) => e.name), ["GITHUB_TOKEN"]);
  assert.deepEqual(mod.prompts![0]!.env!.map((e) => e.name), ["GITHUB_TOKEN"]);
  assert.equal(mod.scripts[1]!.name, "use");
});
