import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

// `env { NAME: path }` const paths: a module const declared before the clause,
// a def `const` declared before a nested declaration, or the `module` record.
// A def parameter / local, an import alias path, a later const, an unknown
// name or field, and a non-scalar value are E_VALIDATE.

function build(lines: string[], extra: Record<string, string> = {}): void {
  const root = mkdtempSync(join(tmpdir(), "jaiph-env-clause-val-"));
  try {
    const entry = join(root, "m.jh");
    writeFileSync(entry, `${lines.join("\n")}\n`);
    for (const [name, text] of Object.entries(extra)) writeFileSync(join(root, name), text);
    buildScripts(entry, join(root, "out"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const MAIN = ["export def main() {", '  log "x"', "}"];

test("valid: module const, record field, number / boolean consts, module record, def const before a nested decl", () => {
  build([
    'const db = { name: "app", host: "localhost", port: 5432, ssl: true }',
    "const n = 3",
    "script from_const env {",
    "  PGHOST: db.host",
    "  PGDATABASE: db.name",
    '  DATABASE_URL: "postgres://${db.host}/${db.name}"',
    "  PGPORT: db.port",
    "  SSL: db.ssl",
    "  N: n",
    "  MOD: module.name",
    "} = 'psql'",
    'prompt p(x) env { HOST: db.host, URL: "${host.K}/${db.name}" } = "${x}"',
    "export def main() {",
    '  const c = "local"',
    "  script s env { X: c } = 'echo $X'",
    '  prompt q(t) env { X: "${c}" } = "${t}"',
    "  s()",
    "}",
  ]);
});

test("a def parameter in ${…} or as a path is E_VALIDATE", () => {
  assert.throws(
    () => build(["export def main(who) {", '  script s env { X: "${who}" } = \'echo $X\'', "  s()", "}"]),
    /E_VALIDATE "who" is a parameter; an env value reads only a const/,
  );
  assert.throws(
    () => build(["export def main(who) {", "  script s env { X: who } = 'echo $X'", "  s()", "}"]),
    /E_VALIDATE "who" is a parameter/,
  );
});

test("a const declared after the clause is E_VALIDATE (module and def level)", () => {
  assert.throws(
    () => build(["script s env { X: late } = 'echo $X'", 'const late = "v"', ...MAIN]),
    /E_VALIDATE const "late" is declared after this env clause/,
  );
  assert.throws(
    () => build(["export def main() {", "  script s env { X: c } = 'echo $X'", '  const c = "v"', "  s()", "}"]),
    /E_VALIDATE const "c" is declared after this env clause/,
  );
});

test("lib.name from another module is E_VALIDATE (a const is not imported)", () => {
  assert.throws(
    () => build(['import "./lib.jh" as lib', "script s env { X: lib.name } = 'echo $X'", ...MAIN], { "lib.jh": 'const name = "n"\n' }),
    /E_VALIDATE "lib" is an import; a const is not imported/,
  );
});

test("unknown name, unknown field, record / array / module field errors are E_VALIDATE", () => {
  const cases: Array<[string[], RegExp]> = [
    [["script s env { X: nope } = 'x'", ...MAIN], /E_VALIDATE unknown name "nope" in env value/],
    [['const db = { host: "h" }', "script s env { X: db.port } = 'x'", ...MAIN], /E_VALIDATE/],
    [['const db = { host: "h" }', "script s env { X: db } = 'x'", ...MAIN], /E_VALIDATE env value must be a string, number, or boolean/],
    [['const xs = ["a"]', "script s env { X: \"${xs}\" } = 'x'", ...MAIN], /E_VALIDATE env value must be a string, number, or boolean/],
    [['const v = "s"', "script s env { X: v.f } = 'x'", ...MAIN], /E_VALIDATE "v" is not a typed/],
    [["script s env { X: module.nope } = 'x'", ...MAIN], /E_VALIDATE "module.nope" is not a module field/],
    [["script s env { X: main } = 'x'", ...MAIN], /E_VALIDATE "main" is a def; an env value reads only a const/],
  ];
  for (const [lines, re] of cases) assert.throws(() => build(lines), re, lines.join(" / "));
});

test("an absent optional const value is E_VALIDATE", () => {
  assert.throws(
    () =>
      build([
        "type U = { name: string? }",
        "export def main(u: U) {",
        "  const n = u.name",
        "  script s env { X: n } = 'echo $X'",
        "  s()",
        "}",
      ]),
    /E_VALIDATE env value must be a string, number, or boolean/,
  );
});

test("${host.USER} outside an env binding is not a grant read", () => {
  assert.throws(() => build(["export def main() {", '  log "${host.USER}"', "}"]), /E_VALIDATE/);
});

test("a file that still says `use KEY` is E_PARSE", () => {
  assert.throws(() => build([
    'import script "./gh.sh" as gh use GITHUB_TOKEN',
    "script s use GITHUB_TOKEN NPM_TOKEN = 'echo x'",
    'prompt p(x) use GITHUB_TOKEN = "${x}"',
    "export def main() {",
    "  s()",
    "  gh()",
    "}",
  ], { "gh.sh": "#!/usr/bin/env bash\necho x\n" }), /E_PARSE host keys go in an env block: env \{ KEY \}/);
});
