// `env { … }` clause on scripts, `import script`, and named prompts (module
// level and nested): entries, bindings, multi-line blocks, the E_PARSE /
// E_ENV_RESERVED rejections, the formatter's spelling, and that a flat `use`
// list stays exactly what it was.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import { emitModule } from "../format";

const MIGRATE = [
  "script migrate env {",
  '  DATABASE_URL: "postgres://${host.USER}:${host.PASSWORD}@${host.HOST}/${host.DB}"',
  "} = 'psql \"$DATABASE_URL\" -f migrate.sql'",
];

test("migrate: a multi-line block with a ${host.KEY} binding string; = and body follow the }", () => {
  const mod = parsejaiph(MIGRATE.join("\n"), "t.jh");
  const s = mod.scripts[0]!;
  assert.equal(s.body, 'psql "$DATABASE_URL" -f migrate.sql');
  assert.equal(s.use, undefined);
  assert.deepEqual(s.env?.map((e) => e.name), ["DATABASE_URL"]);
  const v = s.env![0]!.value!;
  assert.ok("parts" in v);
  assert.deepEqual(v.parts, ["postgres://", { host: "USER" }, ":", { host: "PASSWORD" }, "@", { host: "HOST" }, "/", { host: "DB" }]);
});

test("connect: `DATABASE_URL: host.DB_URL` is a grant ref", () => {
  const mod = parsejaiph("script connect env {\n  DATABASE_URL: host.DB_URL\n} = 'psql \"$DATABASE_URL\"'", "t.jh");
  assert.deepEqual(mod.scripts[0]!.env, [{ name: "DATABASE_URL", value: { ref: { host: "DB_URL" } }, loc: { line: 2, col: 3 } }]);
});

test("from_const: const paths and ${const.field} in a string", () => {
  const src = [
    'const db = { name: "app", host: "localhost" }',
    "script from_const env {",
    "  PGHOST: db.host",
    "  PGDATABASE: db.name",
    '  DATABASE_URL: "postgres://${db.host}/${db.name}"',
    "} = 'psql \"$DATABASE_URL\"'",
  ].join("\n");
  const env = parsejaiph(src, "t.jh").scripts[0]!.env!;
  assert.deepEqual(env[0]!.value, { ref: { path: ["db", "host"] } });
  assert.deepEqual(env[1]!.value, { ref: { path: ["db", "name"] } });
  const v = env[2]!.value!;
  assert.ok("parts" in v);
  assert.deepEqual(v.parts, ["postgres://", { path: ["db", "host"] }, "/", { path: ["db", "name"] }]);
});

test("named prompts: analyze (bare key) and the two account prompts; `,` separators; single line", () => {
  const src = [
    'prompt analyze(log) env { GITHUB_TOKEN } = """',
    "  ${log}",
    '"""',
    "prompt work(task) env {",
    '  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_WORK}"',
    '} = """',
    "  ${task}",
    '"""',
    'export prompt personal(task) env { ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_PERSONAL}", X: host.Y } = "${task}"',
    "export def main() {",
    '  prompt analyze("x")',
    "}",
  ].join("\n");
  const [analyze, work, personal] = parsejaiph(src, "t.jh").prompts!;
  assert.deepEqual(analyze!.env, [{ name: "GITHUB_TOKEN", loc: { line: 1, col: 27 } }]);
  assert.equal(work!.raw, '"${task}"');
  assert.deepEqual(work!.env![0]!.value, { parts: [{ host: "ANTHROPIC_API_KEY_WORK" }], raw: '"${host.ANTHROPIC_API_KEY_WORK}"' });
  assert.deepEqual(personal!.env!.map((e) => e.name), ["ANTHROPIC_API_KEY", "X"]);
});

test("nested script and nested prompt take the same block; the def body continues after it", () => {
  const src = [
    "export def main() {",
    '  const c = "v"',
    "  script s env {",
    "    A: c",
    "  } = 'echo $A'",
    "  prompt p(t) env { ANTHROPIC_API_KEY: host.K } = \"${t}\"",
    "  s()",
    "}",
  ].join("\n");
  const steps = parsejaiph(src, "t.jh").defs[0]!.steps.filter((s) => s.type !== "trivia");
  assert.deepEqual(steps.map((s) => s.type), ["const", "local_decl", "local_decl", "exec"]);
  const [, s, p] = steps;
  assert.ok(s!.type === "local_decl" && s.decl.kind === "script");
  assert.deepEqual(s.decl.script.env![0]!.value, { ref: { path: ["c"] } });
  assert.ok(p!.type === "local_decl" && p.decl.kind === "prompt");
  assert.deepEqual(p.decl.prompt.env![0]!.value, { ref: { host: "K" } });
});

test("import script: env block, with returns on the closing line", () => {
  const src = ['import script "./x.sh" as xs env {', "  A", "  B: host.C", "} returns { ok: boolean }"].join("\n");
  const si = parsejaiph(src, "t.jh").scriptImports![0]!;
  assert.equal(si.alias, "xs");
  assert.deepEqual(si.env!.map((e) => e.name), ["A", "B"]);
  assert.equal(si.returns?.kind, "record");
});

test("flat use KEY … still parses on a script, a prompt, and an import script", () => {
  const src = [
    'import script "./gh.sh" as gh use GITHUB_TOKEN',
    "script s use GITHUB_TOKEN NPM_TOKEN = 'echo x'",
    'prompt p(x) use GITHUB_TOKEN NPM_TOKEN = "${x}"',
  ].join("\n");
  const mod = parsejaiph(src, "t.jh");
  assert.deepEqual(mod.scripts[0]!.use, ["GITHUB_TOKEN", "NPM_TOKEN"]);
  assert.equal(mod.scripts[0]!.env, undefined);
  assert.deepEqual(mod.prompts![0]!.use, ["GITHUB_TOKEN", "NPM_TOKEN"]);
  assert.deepEqual(mod.scriptImports![0]!.use, ["GITHUB_TOKEN"]);
});

test("E_PARSE: empty block, no braces, use { }, duplicates, bad host / env refs", () => {
  const cases: Array<[string, RegExp]> = [
    ["script a env {} = 'x'", /E_PARSE host keys go in an env block: env \{ KEY \}/],
    ["script a env KEY = 'x'", /E_PARSE host keys go in an env block: env \{ KEY \}/],
    ['prompt p() env GITHUB_TOKEN = "x"', /E_PARSE host keys go in an env block/],
    ["script a use { KEY } = 'x'", /E_PARSE use takes a flat list/],
    ["script a env { A, A } = 'x'", /E_PARSE duplicate env name "A"/],
    ["script a env { A: host.B, A: host.C } = 'x'", /E_PARSE duplicate env name "A"/],
    ["script a env { A: \"${host}\" } = 'x'", /E_PARSE host reads one grant key: host.KEY/],
    ["script a env { A: \"${host.K:-x}\" } = 'x'", /E_PARSE env bindings interpolate only/],
    ["script a env { A: \"${env.K}\" } = 'x'", /E_PARSE env.KEY is not a value/],
    ["script a env { A: host } = 'x'", /E_PARSE host reads one grant key/],
    ["script a env { A: host.B.C } = 'x'", /E_PARSE host reads one grant key/],
    ["script a env { A: env.K } = 'x'", /E_PARSE env.KEY is not a value/],
    ["script a env { A: 'x' } = 'x'", /E_PARSE env binding value must be/],
    ["script a env { A } 'x'", /E_PARSE script definitions require = after the name/],
  ];
  for (const [src, re] of cases) assert.throws(() => parsejaiph(src, "t.jh"), re, src);
});

test("E_ENV_RESERVED: a reserved child name, bare key, or ${host.KEY}", () => {
  for (const src of [
    "script a env { JAIPH_RUN_ID } = 'x'",
    "script a env { JAIPH_CHAIN_KEY: host.A } = 'x'",
    "script a env { A: \"${host.JAIPH_ENV_GRANT}\" } = 'x'",
    "script a env { A: host.JAIPH_RUN_SUMMARY_FILE } = 'x'",
  ]) {
    assert.throws(() => parsejaiph(src, "t.jh"), /E_PARSE E_ENV_RESERVED/, src);
  }
});

test("`env` is reserved: script, alias, def, const, prompt names", () => {
  for (const src of [
    "script env = 'x'",
    'import script "./x.sh" as env',
    'import "./x.jh" as env',
    "def env() {\n}",
    'const env = "x"',
    'prompt env(x) = "x"',
    "export def main() {\n  const env = \"x\"\n}",
    "export def main() {\n  script env = 'x'\n}",
  ]) {
    assert.throws(() => parsejaiph(src, "t.jh"), /E_PARSE .*"env" is reserved/, src);
  }
});

test("a #!/usr/bin/env jaiph shebang is not the clause", () => {
  const mod = parsejaiph("#!/usr/bin/env jaiph\nscript a = 'echo x'\nexport def main() {\n  a()\n}\n", "t.jh");
  assert.equal(mod.scripts[0]!.env, undefined);
  assert.equal(mod.scripts[0]!.body, "echo x");
  assert.equal(mod.defs[0]!.name, "main");
});

test("formatter: env { KEY } stays on the line, other blocks go one entry per line, flat use stays flat", () => {
  const src = [
    'import script "./x.sh" as xs env { A, B: host.C } returns { ok: boolean }',
    "",
    "script one env {",
    "  GITHUB_TOKEN",
    "} = 'gh'",
    "",
    "script flat use GITHUB_TOKEN NPM_TOKEN = 'gh'",
    "",
    'prompt work(task) env { ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_WORK}", N: db.name } = "${task}"',
    "",
    "export def main() {",
    "  script s env { A: host.B } = 'echo $A'",
    "  s()",
    "}",
  ].join("\n");
  const out = emitModule(parsejaiph(src, "t.jh"));
  const expected = [
    'import script "./x.sh" as xs env {',
    "  A",
    "  B: host.C",
    "} returns { ok: boolean }",
    "",
    "script one env { GITHUB_TOKEN } = 'gh'",
    "",
    "script flat use GITHUB_TOKEN NPM_TOKEN = 'gh'",
    "",
    "prompt work(task) env {",
    '  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_WORK}"',
    "  N: db.name",
    '} = "${task}"',
    "",
    "export def main() {",
    "  script s env {",
    "    A: host.B",
    "  } = 'echo $A'",
    "  s()",
    "}",
    "",
  ].join("\n");
  assert.equal(out, expected);
  assert.equal(emitModule(parsejaiph(out, "t.jh")), out, "one-step convergence");
});
