// A field path in a record / array literal keeps its static JSON type: a
// `boolean` field copies as a JSON boolean and a `number` field as a JSON number
// (never their text), in a record literal, a comprehension, a nested literal, and
// a `??` default. A typed def's returned value is checked against its declared
// type at runtime, so a string where the type says `boolean` fails the def.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

type RunOut = { status: number; returned: string; err: string };

async function run(lines: string[], validate = true): Promise<RunOut> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-lit-scalar-rt-"));
  try {
    const jh = join(root, "m.jh");
    writeFileSync(jh, [...lines, ""].join("\n"));
    // `buildScripts` also validates; an unchecked run (as `--raw`) skips it.
    const scriptsDir = validate ? buildScripts(jh, root).scriptsDir : join(root, "scripts");
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain([]);
    const returnFile = join(runtime.getRunDir(), "return_value.txt");
    // The failing step's error, propagated to the `main` def's `.err` capture.
    const errName = readdirSync(runtime.getRunDir()).find((f) => f.includes("def__main") && f.endsWith(".err"));
    return {
      status,
      returned: status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "",
      err: errName ? readFileSync(join(runtime.getRunDir(), errName), "utf8") : "",
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const MK = [
  "type C = { ok: boolean, n: number, why: string }",
  "script mk = python3'''",
  `  print('{"ok": true, "n": 3, "why": "x"}')`,
  "'''",
  "returns C",
];

test("record literal copying boolean / number field paths keeps their JSON type (typed def)", async () => {
  const r = await run([
    ...MK,
    "def copy(): C {",
    "  const c = mk()",
    "  return { ok: c.ok, n: c.n, why: c.why }",
    "}",
    "export def main(): C {",
    "  const r = copy()",
    "  return r",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, '{"ok":true,"n":3,"why":"x"}');
});

test("record literal copying field paths keeps their JSON type (untyped def, no return check)", async () => {
  const r = await run([
    ...MK,
    "export def main() {",
    "  const c = mk()",
    "  return { ok: c.ok, n: c.n, why: c.why, nested: { ok: c.ok, ns: [c.n, c.n] } }",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, '{"ok":true,"n":3,"why":"x","nested":{"ok":true,"ns":[3,3]}}');
});

test("comprehension over a number field returns JSON numbers", async () => {
  const r = await run([
    "type R = { n: number }",
    "def f(xs: [R]): [number] {",
    "  return [r.n for r in xs]",
    "}",
    "export def main(): [number] {",
    "  const out = f([{ n: 1 }, { n: 2 }])",
    "  return out",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, "[1,2]");
});

test("comprehension element record copying a boolean field keeps a JSON boolean (untyped def)", async () => {
  const r = await run([
    "type X = { ok: boolean, n: number }",
    "type L = { xs: [X] }",
    "script load = '''",
    `  printf '%s' '{"xs":[{"ok":true,"n":1},{"ok":false,"n":2}]}'`,
    "'''",
    "returns L",
    "export def main() {",
    "  const r = load()",
    "  return [{ ok: x.ok, inner: { n: x.n } } for x in r.xs]",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, '[{"ok":true,"inner":{"n":1}},{"ok":false,"inner":{"n":2}}]');
});

test("comprehension over a number field yields JSON numbers without a typed return", async () => {
  const r = await run([
    "type R = { n: number }",
    "type L = { xs: [R] }",
    "script load = '''",
    `  printf '%s' '{"xs":[{"n":1},{"n":2}]}'`,
    "'''",
    "returns L",
    "export def main() {",
    "  const l = load()",
    "  return [r.n for r in l.xs]",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, "[1,2]");
});

test("?? on an optional boolean / number field keeps the JSON type, present and absent", async () => {
  const src = (json: string): string[] => [
    "type O = { ok: boolean?, n: number? }",
    "script load = '''",
    `  printf '%s' '${json}'`,
    "'''",
    "returns O",
    "export def main() {",
    "  const r = load()",
    "  return { ok: r.ok ?? false, n: r.n ?? 0, xs: [r.n ?? 7] }",
    "}",
  ];
  const present = await run(src('{"ok":true,"n":5}'));
  assert.equal(present.status, 0);
  assert.equal(present.returned, '{"ok":true,"n":5,"xs":[5]}');
  const absent = await run(src("{}"));
  assert.equal(absent.status, 0);
  assert.equal(absent.returned, '{"ok":false,"n":0,"xs":[7]}');
});

test("?? on an optional number / boolean parameter keeps the JSON type, passed and left off", async () => {
  // A passed `count: number?` is held as text; without this the field read
  // {"n":"5"} when passed but {"n":0} when left off (untyped def, no return check).
  const src = (args: string): string[] => [
    "def show(count: number?, on: boolean?) {",
    "  return { n: count ?? 0, b: on ?? false }",
    "}",
    "export def main() {",
    `  const x = show(${args})`,
    "  return x",
    "}",
  ];
  const passed = await run(src("5, true"));
  assert.equal(passed.status, 0);
  assert.equal(passed.returned, '{"n":5,"b":true}');
  const leftOff = await run(src(""));
  assert.equal(leftOff.status, 0);
  assert.equal(leftOff.returned, '{"n":0,"b":false}');
});

test("a number parameter copied by name into a typed return reads as a JSON number", async () => {
  const r = await run([
    "type K = { count: number, on: boolean }",
    "def mk(n: number, b: boolean): K {",
    "  return { count: n, on: b }",
    "}",
    "export def main(): K {",
    "  const k = mk(4, true)",
    "  return k",
    "}",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.returned, '{"count":4,"on":true}');
});

test("a typed def returning a string where its type has a boolean fails naming the field", async () => {
  // The validator rejects this statically; the runtime graph is built unchecked
  // (as for a `--raw` run), so the runtime return check is what catches it.
  const r = await run([
    "type C = { ok: boolean, why: string }",
    "def copy(): C {",
    '  return { ok: "yes", why: "x" }',
    "}",
    "export def main() {",
    "  const c = copy()",
    '  return "${c.why}"',
    "}",
  ], false);
  assert.equal(r.status, 1);
  assert.match(r.err, /def "copy" returns C: ok expected boolean, got string/);
});
