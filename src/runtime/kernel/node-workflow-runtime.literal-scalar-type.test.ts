// A field path in a record / array literal keeps its static JSON type: a
// `boolean` field copies as a JSON boolean and a `number` field as a JSON number
// (never their text), in a record literal, a comprehension, a nested literal, and
// a `??` default. A name bound to a `number` / `boolean` value (a parameter, a
// `for` / comprehension / `fold` element, `const m = n`) keeps that type when
// copied by name, in an untyped def too; a `string` that looks like a number stays
// a string. A typed def's returned value is checked against its declared type at
// runtime, so a string where the type says `boolean` fails the def.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

/** `logs` maps a def name to its `.out` artifact (the def's `log` lines). */
type RunOut = { status: number; returned: string; err: string; logs: Map<string, string> };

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
    const files = readdirSync(runtime.getRunDir());
    const errName = files.find((f) => f.includes("def__main") && f.endsWith(".err"));
    const logs = new Map<string, string>();
    for (const f of files) {
      const m = /def__(\w+)\.out$/.exec(f);
      if (m) logs.set(m[1]!, (logs.get(m[1]!) ?? "") + readFileSync(join(runtime.getRunDir(), f), "utf8"));
    }
    return {
      status,
      returned: status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "",
      err: errName ? readFileSync(join(runtime.getRunDir(), errName), "utf8") : "",
      logs,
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

test("number / boolean parameters copied by name keep their JSON type in an untyped def", async () => {
  const r = await run([
    "def show(n: number, ok: boolean, nums: [number]) {",
    "  const y = { n: n, ok: ok }",
    '  log "${y}"',
    "  const z = [v for v in nums]",
    '  log "${z}"',
    '  log "${n} ${ok}"',
    "}",
    "export def main() {",
    "  show(3, true, [1, 2])",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("show"), '{"n":3,"ok":true}\n[1,2]\n3 true\n');
});

test("for / fold elements, const copies, and nested defs keep number / boolean types", async () => {
  const r = await run([
    "type P = { ok: boolean, n: number }",
    "script load = '''",
    `  printf '%s' '{"ok":false,"n":7}'`,
    "'''",
    "returns P",
    "def show(n: number, nums: [number], flags: [boolean]) {",
    "  const p = load()",
    "  const m = n",
    "  const b = p.ok",
    "  const k = nums.length",
    "  def inner() {",
    "    return { m: m }",
    "  }",
    "  const i = inner()",
    "  for v in nums {",
    "    const e = { v: v }",
    '    log "${e}"',
    "  }",
    "  const g = flags fold (acc: string = \"\", x) {",
    "    const e = { x: x }",
    '    return "${acc}${e}"',
    "  }",
    "  return { m: m, b: b, k: k, i: i, g: g }",
    "}",
    "export def main() {",
    "  const out = show(4, [1, 2], [true, false])",
    "  return out",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("show"), '{"v":1}\n{"v":2}\n');
  assert.equal(r.returned, '{"m":4,"b":false,"k":2,"i":"{\\"m\\":4}","g":"{\\"x\\":true}{\\"x\\":false}"}');
});

test("a string parameter holding \"3\" copies as a string", async () => {
  const r = await run([
    "def show(s: string, t: string) {",
    "  return { s: s, xs: [s, t] }",
    "}",
    "export def main() {",
    '  const out = show("3", "true")',
    "  return out",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.returned, '{"s":"3","xs":["3","true"]}');
});

test("a typed def copying a string parameter where its type says boolean fails naming the field", async () => {
  // A `string` "true" is never read back as a boolean: the runtime return check
  // (graph built unchecked, as for `--raw`) rejects it.
  const r = await run([
    "type C = { ok: boolean, why: string }",
    "def copy(s: string): C {",
    '  return { ok: s, why: "x" }',
    "}",
    "export def main() {",
    '  const c = copy("true")',
    '  return "${c.why}"',
    "}",
  ], false);
  assert.equal(r.status, 1);
  assert.match(r.err, /def "copy" returns C: ok expected boolean, got string/);
});

test("a nested def reads an enclosing record const; a same-named parameter shadows it", async () => {
  const r = await run([
    "def show(n: number) {",
    "  const r = { a: n }",
    "  def inner() {",
    '    return "${r}"',
    "  }",
    "  def param(r) {",
    '    return "${r}"',
    "  }",
    "  const i = inner()",
    '  const p = param("x")',
    "  return { i: i, p: p }",
    "}",
    "export def main() {",
    "  const out = show(4)",
    "  return out",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.returned, '{"i":"{\\"a\\":4}","p":"x"}');
});

test("a const shadowing an async handle or an absent optional reads its own value", async () => {
  const r = await run([
    "def f() {",
    '  return "fromhandle"',
    "}",
    "export def main(x: string?) {",
    "  const h = async f()",
    '  const k = "a"',
    '  if k == "a" {',
    '    const h = "shadow"',
    "    const x = async f()",
    '    return "${h}|${x ?? "dflt"}"',
    "  }",
    '  return "none"',
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.returned, "shadow|fromhandle");
});

test("an unchecked annotated const binds its literal typed only when the annotation names that scalar type", async () => {
  // Built unchecked (as `--raw`): the compiler would reject `const s: string = 3`,
  // and the runtime must not turn it into a number on its own.
  const r = await run([
    "export def main() {",
    "  const s: string = 3",
    "  const n: number = 3",
    "  return { s: s, n: n }",
    "}",
  ], false);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.returned, '{"s":"3","n":3}');
});

test("a nested def types the enclosing number / boolean / optional / record names like the runtime binds them", async () => {
  // A copied enclosing number is a JSON number, so a `string` field rejects it at compile time.
  for (const decl of ["  const n: number = 3", ""]) {
    const params = decl === "" ? "n: number" : "";
    await assert.rejects(
      run([
        "type S = { v: string }",
        `def outer(${params}): S {`,
        ...(decl ? [decl] : []),
        "  def inner(): S {",
        "    return { v: n }",
        "  }",
        "  return inner()",
        "}",
        "export def main() {",
        `  return outer(${params ? "3" : ""})`,
        "}",
      ]),
      /def "inner" returns S: v: expected string, got number/,
    );
  }
  const r = await run([
    "type S = { v: number }",
    "type O = { n: number, ok: boolean }",
    "script load = '''",
    `  printf '%s' '{"n":5,"ok":true}'`,
    "'''",
    "returns O",
    "def outer(n: number, p: number?, q: number?) {",
    "  const o = load()",
    "  def inner(): S {",
    "    return { v: n }",
    "  }",
    "  def opt() {",
    "    return { a: p ?? 9, b: q, f: o.n, ok: o.ok }",
    "  }",
    "  const x = inner()",
    "  const y = opt()",
    "  return { x: x, y: y }",
    "}",
    "export def main() {",
    "  return outer(3)",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  // `q` is absent in the enclosing def, so it stays absent (the field is dropped), never "".
  assert.equal(r.returned, '{"x":{"v":3},"y":"{\\"a\\":9,\\"f\\":5,\\"ok\\":true}"}');
});

test("a dotted-field match arm returns the field's typed value, not the path text", async () => {
  const r = await run([
    "type O = { n: number, b: boolean, s: string }",
    "type T = { n: number, b: boolean, s: string }",
    "script load = '''",
    `  printf '%s' '{"n":3,"b":true,"s":"hi"}'`,
    "'''",
    "returns O",
    "def f(k: string): T {",
    "  const r = load()",
    '  const n = match k { "a" => r.n, _ => r.n }',
    '  const b = match k { "a" => r.b, _ => r.b }',
    '  const s = match k { "a" => r.s, _ => "x" }',
    '  log "${s}"',
    "  return { n: n, b: b, s: s }",
    "}",
    "export def main() {",
    '  return f("a")',
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("f"), "hi\n");
  assert.equal(r.returned, '{"n":3,"b":true,"s":"hi"}');
});

test("an if string operand with an escaped quote compares the decoded text, enum fields included", async () => {
  const r = await run([
    'type E = "a\\"b" | "c"',
    "type R = { e: E }",
    "script s = '''",
    `  printf '%s' '{"e":"a\\"b"}'`,
    "'''",
    "returns R",
    "export def main() {",
    "  const r = s()",
    '  const x = "a\\"b"',
    '  if x == "a\\"b" && r.e == "a\\"b" {',
    '    log "eq"',
    "  }",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("main"), "eq\n");
});

test("an inline ?? number literal default prints canonical JSON text, like a bound one", async () => {
  const r = await run([
    "def f(p: number?) {",
    "  const v = p ?? 1.50",
    '  log "bound=${v} inline=${p ?? 1.50} whole=${p ?? 3.0} zero=${p ?? -0.0}"',
    '  const s = "s=${p ?? 1.50}"',
    "  log s",
    "  g(p ?? 2.50)",
    "}",
    "def g(x) {",
    '  log "arg=${x}"',
    "}",
    "export def main() {",
    "  f()",
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("f"), "bound=1.5 inline=1.5 whole=3 zero=0\ns=1.5\n");
  assert.equal(r.logs.get("g"), "arg=2.5\n");
});

test("an escaped quote in a record / array literal string field is decoded, like a quoted const", async () => {
  // Before: the field kept the backslash (`a\"b`), so it matched neither an enum
  // value `"a\"b"` (E_VALIDATE "not assignable") nor an `if x == "a\"b"` operand.
  const r = await run([
    'type R = { e: "a\\"b" | "c" }',
    "export def main() {",
    '  const r: R = { e: "a\\"b" }',
    '  const xs = ["a\\"b", "c"]',
    "  for x in xs {",
    '    if x == "a\\"b" {',
    '      log "hit ${x}"',
    "    }",
    "  }",
    '  log "r=${r} xs=${xs}"',
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("main"), 'hit a"b\nr={"e":"a\\"b"} xs=["a\\"b","c"]\n');
});

test("an escaped quote in a ?? default inside ${…} keeps working in a literal field and a string", async () => {
  // The `\"` decode skips `${…}` spans: decoding the default's own escape first left
  // `${o.p ?? "d"q"}`, an unresolved interpolation at run time.
  const r = await run([
    "type R = { p: string? }",
    "export def main() {",
    "  const o: R = {}",
    '  const d = { v: "${o.p ?? "d\\"q"}", w: "a\\"b" }',
    '  const a = ["${o.p ?? "d\\"q"}"]',
    '  const s = "${o.p ?? "d\\"q"} \\"x\\""',
    '  log "${d} ${a} ${s}"',
    "}",
  ]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.logs.get("main"), '{"v":"d\\"q","w":"a\\"b"} ["d\\"q"] d"q "x"\n');
});
