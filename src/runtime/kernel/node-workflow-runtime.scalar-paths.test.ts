// A `number` / `boolean` keeps its JSON type on every path into and out of a def,
// and a `string` holding "3" / "true" stays a string. Table-driven: every source
// (how a name gets its value) is paired with every sink (where the value is
// copied as JSON), and each case asserts the exact JSON the sink produced, so a
// value that arrives as text ("3" instead of 3) fails the case.
//
// Sources: a typed parameter bound by `jaiph run` (the same entry binding
// `jaiph serve` and `jaiph mcp` use, see e2e/tests/171_scalar_paths.sh), an
// optional parameter passed / absent with `??`, a def-to-def typed parameter, a
// const from a typed def call, from a typed def's record field, from a typed
// script's record field, from a typed prompt's field, from a `match` whose arms
// are typed calls, from `x ?? <default>` on an absent optional field, from a
// forced `async` call, from an annotated number literal (`const n: number = 3` /
// `= -1`), and a channel message payload received by a typed route.
//
// Sinks: a record literal, an array literal, a nested literal, a comprehension, a
// `fold` accumulator, a `send` to a typed channel, a typed def `return` of a
// record (in the run's `return_value.txt`), passing the value on to a typed
// parameter whose def returns it typed, and the same through an untyped def.
//
// Pairs that cannot occur, by design:
// - A boolean literal const (`const b: boolean = true`): the parser reads a bare
//   `true` on a const right-hand side as a name, so the program is E_VALIDATE.
//   Boolean literals enter through record fields, call arguments, `??`
//   defaults, and fold initial values, which the other sources cover.
// - An unannotated `const n = 3` / `= -1` is a `string` (no static number type),
//   so it stays text everywhere; covered by the `string` rows below.
// - A module-level `const LIMIT: number = 3`: a module-level annotation needs a
//   record or array literal value (E_PARSE), so a module number is a field of one.
// - A typed script returning a bare scalar (`returns number`): `returns` must
//   name a record or a list, so a script's number arrives as a record field.
// - A `match` arm that is a number / boolean literal (`"a" => 3`): an arm body is
//   a string, a name, a field path, or a call, so the arms here are typed calls.
// - An untyped def's result is a `string` (its return widens to text, exactly as
//   a record does), so the `untyped_ret` sink expects text for every source.
// - The run summary (run_summary.jsonl) does not carry a def's return value; the
//   returned JSON lives in `return_value.txt`, which `jaiph serve` / `jaiph mcp`
//   read for their structured output (covered by the e2e test).
// - A route target's own `return` is discarded, so the channel source is checked
//   through a script argument (a record argument widens to canonical JSON).
// `*.test.jh` sources and sinks (`mock def`, `mock script`, a test-step argument,
// a test read, `expect_equal`) are at the end of this file.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts, buildScriptsFromGraph, collectDiagnostics, loadModuleGraph } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { runTestFile } from "./node-test-runner";

/** One scalar kind: its type, source literal, JSON text, script JSON, and a different default. */
type Kind = { type: string; lit: string; json: string; dflt: string };
const NUMBER: Kind = { type: "number", lit: "3", json: "3", dflt: "0" };
const BOOLEAN: Kind = { type: "boolean", lit: "true", json: "true", dflt: "false" };
const STRING: Kind = { type: "string", lit: '"3"', json: '"3"', dflt: '""' };

/**
 * A source binds `v` (type `T`). `mode` places the sink body: in `main` (with
 * `params` / `args`), in a def `sink(v: T)` that `main` calls with the literal, or
 * in a route target `sink(m: R, …)` that saves the sink value through a script.
 */
type Source = {
  name: string;
  kinds: Kind[];
  mode: "main" | "inner" | "route";
  pre?: (k: Kind) => string[];
  params?: (k: Kind) => string;
  args?: (k: Kind) => string[];
  bind?: (k: Kind) => string[];
  env?: (k: Kind) => Record<string, string>;
};

const SOURCES: Source[] = [
  { name: "run param", kinds: [NUMBER, BOOLEAN, STRING], mode: "main", params: (k) => `v: ${k.type}`, args: (k) => [k.type === "string" ? "3" : k.lit] },
  {
    name: "run optional param, passed",
    kinds: [NUMBER, BOOLEAN, STRING],
    mode: "main",
    params: (k) => `p: ${k.type}?`,
    args: (k) => [k.type === "string" ? "3" : k.lit],
    bind: (k) => [`const v = p ?? ${k.dflt}`],
  },
  { name: "run optional param, absent", kinds: [NUMBER, BOOLEAN, STRING], mode: "main", params: (k) => `p: ${k.type}?`, bind: (k) => [`const v = p ?? ${k.lit}`] },
  { name: "def-to-def param", kinds: [NUMBER, BOOLEAN, STRING], mode: "inner" },
  { name: "typed def call", kinds: [NUMBER, BOOLEAN, STRING], mode: "main", bind: (k) => [`const v = id(${k.lit})`] },
  { name: "typed def record field", kinds: [NUMBER, BOOLEAN, STRING], mode: "main", bind: (k) => [`const r = wrap(${k.lit})`, "const v = r.n"] },
  {
    name: "typed script record field",
    kinds: [NUMBER, BOOLEAN, STRING],
    mode: "main",
    pre: (k) => ["script load = '''", `  printf '%s' '{"n":${k.json}}'`, "'''", "returns R"],
    bind: () => ["const r = load()", "const v = r.n"],
  },
  {
    name: "typed prompt field",
    kinds: [NUMBER, BOOLEAN, STRING],
    mode: "main",
    bind: () => ['const r = prompt "give n" returns R', "const v = r.n"],
    env: (k) => ({ JAIPH_TEST_MODE: "1", JAIPH_MOCK_RESPONSES_JSON: JSON.stringify([{ response: `{"n":${k.json}}` }]) }),
  },
  {
    name: "match of typed calls",
    kinds: [NUMBER, BOOLEAN, STRING],
    mode: "main",
    bind: (k) => ['const key = "a"', `const v = match key { "a" => id(${k.lit}), _ => id(${k.dflt}) }`],
  },
  {
    name: "?? default on an absent field",
    kinds: [NUMBER, BOOLEAN, STRING],
    mode: "main",
    pre: () => ["script load_none = 'echo {}'", "returns O"],
    bind: (k) => ["const r = load_none()", `const v = r.n ?? ${k.lit}`],
  },
  { name: "async call, forced", kinds: [NUMBER, BOOLEAN, STRING], mode: "main", bind: (k) => [`const v = async id(${k.lit})`] },
  { name: "annotated literal", kinds: [NUMBER, STRING], mode: "main", bind: (k) => [`const v: ${k.type} = ${k.lit}`] },
  { name: "channel payload", kinds: [NUMBER, BOOLEAN, STRING], mode: "route" },
];

/** A sink: body lines using `v` that end in `return <value>`, the expected JSON, and any declarations. */
type Sink = {
  name: string;
  pre?: (k: Kind) => string[];
  /** The sink def's declared return type, when the sink is a typed `return`. */
  ret?: string;
  body: (k: Kind) => string[];
  expect: (k: Kind) => string;
  /** Read the sink value from the inbox (a `send`) instead of the return value. */
  inbox?: boolean;
  /** Not observable through a route target (its return is discarded). */
  noRoute?: boolean;
};

/** `3` / `true` / `"3"` as the sink copies it; an untyped def's result is always text. */
const textOf = (k: Kind): string => JSON.stringify(k.type === "string" ? "3" : k.lit);

const SINKS: Sink[] = [
  { name: "record literal", body: () => ["return { v: v }"], expect: (k) => `{"v":${k.json}}` },
  { name: "array literal", body: () => ["return [v, v]"], expect: (k) => `[${k.json},${k.json}]` },
  { name: "nested literal", body: () => ["return { o: { xs: [v] } }"], expect: (k) => `{"o":{"xs":[${k.json}]}}` },
  { name: "comprehension", body: () => ['const xs = ["a", "b"]', "return [v for x in xs]"], expect: (k) => `[${k.json},${k.json}]` },
  {
    name: "fold accumulator",
    body: (k) => ['const xs = ["a"]', `const acc = xs fold (a: ${k.type} = ${k.dflt}, x) { return v }`, "return { acc: acc }"],
    expect: (k) => `{"acc":${k.json}}`,
  },
  {
    name: "send to a typed channel",
    pre: () => ["channel out: R -> drain", "def drain(m: R, chan, sender) {", '  log "got"', "}"],
    body: () => ["send { n: v } -> out", 'return "sent"'],
    expect: (k) => `{"n":${k.json}}`,
    inbox: true,
  },
  { name: "typed def return", ret: "R", body: () => ["return { n: v }"], expect: (k) => `{"n":${k.json}}`, noRoute: true },
  { name: "typed param, typed return", body: () => ["const w = id(v)", "return { w: w }"], expect: (k) => `{"w":${k.json}}` },
  { name: "typed param, record return", body: () => ["return wrap(v)"], expect: (k) => `{"n":${k.json}}` },
  {
    name: "untyped def return (text by contract)",
    pre: (k) => [`def untyped(x: ${k.type}) {`, "  return x", "}"],
    body: () => ["const w = untyped(v)", "return { w: w }"],
    expect: (k) => `{"w":${textOf(k)}}`,
  },
];

/** The program for one source × sink × kind, plus its entry args and env. */
function program(src: Source, sink: Sink, k: Kind): { lines: string[]; args: string[]; env: Record<string, string> } {
  const indent = (ls: string[]): string[] => ls.map((l) => `  ${l}`);
  const lines = [
    `type R = { n: ${k.type} }`,
    `type O = { n: ${k.type}? }`,
    `def id(x: ${k.type}): ${k.type} {`,
    "  return x",
    "}",
    `def wrap(x: ${k.type}): R {`,
    "  return { n: x }",
    "}",
    ...(src.pre?.(k) ?? []),
    ...(sink.pre?.(k) ?? []),
  ];
  const ret = sink.ret ? `: ${sink.ret}` : "";
  const body = [...(src.bind?.(k) ?? []), ...sink.body(k)];
  if (src.mode === "main") {
    lines.push(`export def main(${src.params?.(k) ?? ""})${ret} {`, ...indent(body), "}");
  } else if (src.mode === "inner") {
    lines.push(`def sink(v: ${k.type})${ret} {`, ...indent(body), "}", "export def main() {", `  return sink(${k.lit})`, "}");
  } else {
    // The route target saves the sink value (`return X` → `save(X)`); a record
    // argument widens to its canonical JSON.
    const routed = body.map((l) => (l.startsWith("return ") ? `const result = ${l.slice("return ".length)}\nsave(result)` : l));
    lines.push(
      "script save = 'printf \"%s\" \"$1\" > saved.txt'",
      "channel src: R -> sink",
      "def sink(m: R, chan, sender) {",
      ...indent(["const v = m.n", ...routed.flatMap((l) => l.split("\n"))]),
      "}",
      "export def main() {",
      `  send { n: ${k.lit} } -> src`,
      "}",
    );
  }
  return { lines, args: src.args?.(k) ?? [], env: src.env?.(k) ?? {} };
}

type RunOut = { status: number; returned: string; inbox: string; saved: string; err: string };

async function run(lines: string[], args: string[], extraEnv: Record<string, string>): Promise<RunOut> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-scalar-paths-"));
  try {
    const jh = join(root, "m.jh");
    writeFileSync(jh, [...lines, ""].join("\n"));
    const { scriptsDir } = buildScripts(jh, root);
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: { ...process.env, ...extraEnv, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain(args);
    const runDir = runtime.getRunDir();
    const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");
    const inboxDir = join(runDir, "inbox");
    const inbox = existsSync(inboxDir)
      ? readdirSync(inboxDir).filter((f) => f.endsWith("-out.txt")).map((f) => read(join(inboxDir, f))).join("")
      : "";
    const err = readdirSync(runDir).filter((f) => f.endsWith(".err")).map((f) => read(join(runDir, f))).join("");
    return { status, returned: read(join(runDir, "return_value.txt")), inbox, saved: read(join(root, "saved.txt")), err };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const src of SOURCES) {
  for (const sink of SINKS) {
    if (src.mode === "route" && sink.noRoute) continue;
    for (const k of src.kinds) {
      test(`${src.name} (${k.type}) → ${sink.name}`, async () => {
        const p = program(src, sink, k);
        const r = await run(p.lines, p.args, p.env);
        assert.equal(r.status, 0, `${r.err}\n--- program ---\n${p.lines.join("\n")}`);
        const got = sink.inbox ? r.inbox : src.mode === "route" ? r.saved : r.returned;
        assert.equal(got, sink.expect(k), p.lines.join("\n"));
      });
    }
  }
}

test("text sinks print the same text: interpolation and script arguments of typed values", async () => {
  const r = await run(
    [
      "def id(x: number): number {",
      "  return x",
      "}",
      "script echo_args = 'printf \"%s|%s|%s\" \"$1\" \"$2\" \"$3\"'",
      "export def main(p: number?) {",
      "  const a = id(3)",
      "  const c = p ?? -1",
      "  const h = async id(7)",
      "  const t = echo_args(a, c, h)",
      '  return "${a} ${c} ${h} [${t}]"',
      "}",
    ],
    [],
    {},
  );
  assert.equal(r.status, 0, r.err);
  assert.equal(r.returned, "3 -1 7 [3|-1|7]");
});

// --- `jaiph test`: test-step arguments, reads, `mock def`, `mock script`, expect_equal.

const LIB = `type R = { n: number, ok: boolean }
export def id(x: number): number {
  return x
}
export def box(x: number, y: boolean): R {
  return { n: x, ok: y }
}
export def uses_id(): R {
  const a = id(1)
  return { n: a, ok: true }
}
export def shadow(n: number) {
  if n == 3 {
    const n = prompt "give" returns "{ a: string }"
    return { v: n }
  }
  return "none"
}
export def prompt_shadow(x: string?) {
  const r = { a: 1 }
  prompt ask(r, x) = "got \${r} \${x ?? "none"}"
  const out = prompt ask("text", "here")
  return out
}
export def shadow_named(n: number) {
  prompt ask() = "give" returns "{ a: string }"
  if n == 3 {
    const n = prompt ask()
    return { v: n }
  }
  return "none"
}
script load = 'echo unused'
returns R
export def uses_load() {
  const r = load()
  return [r.n, r.ok]
}
`;

async function runTests(testSrc: string): Promise<{ code: number; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-scalar-test-"));
  const outDir = mkdtempSync(join(tmpdir(), "jaiph-scalar-test-build-"));
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  try {
    writeFileSync(join(dir, "m.jh"), LIB);
    writeFileSync(join(dir, "t.test.jh"), testSrc);
    const graph = loadModuleGraph(join(dir, "t.test.jh"), dir);
    assert.deepEqual(collectDiagnostics(graph).formatLines(), []);
    const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
    process.stdout.write = ((s: string | Uint8Array): boolean => {
      if (typeof s !== "string") return orig(s);
      chunks.push(s);
      return true;
    }) as typeof process.stdout.write;
    const code = await runTestFile(graph, dir, scriptsDir, graph.modules.get(graph.entryFile)!.ast.tests ?? []);
    return { code, out: chunks.join("").replace(/\x1b\[[0-9;]*m/g, "").replace(/ \d+s\n/g, " <time>\n") };
  } finally {
    process.stdout.write = orig;
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
}

test("jaiph test: a typed capture and its field reads keep number / boolean through test-step arguments", async () => {
  const r = await runTests(`import "m.jh" as m

test "reads" {
  const r = m.box(3, true)
  expect_equal r "{\\"n\\":3,\\"ok\\":true}"
  const n = r.n
  const ok = r.ok
  const again = m.box(n, ok)
  expect_equal again "{\\"n\\":3,\\"ok\\":true}"
  const i = m.id(n)
  expect_equal i "3"
  const boxed = m.box(i, ok)
  expect_equal boxed "{\\"n\\":3,\\"ok\\":true}"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ reads\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});

test("jaiph test: a mock def's parameter takes the real def's type, so its return is a number", async () => {
  const r = await runTests(`import "m.jh" as m

test "mock def" {
  mock def m.id(x) {
    return x
  }
  const u = m.uses_id()
  expect_equal u "{\\"n\\":1,\\"ok\\":true}"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ mock def\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});

test("jaiph test: a mock script's typed result keeps number / boolean fields", async () => {
  const r = await runTests(`import "m.jh" as m

test "mock script" {
  mock script m.load() {
    echo '{"n": 3, "ok": false}'
  }
  const u = m.uses_load()
  expect_equal u "[3,false]"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ mock script\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});

test("jaiph test: a typed prompt capture shadowing a number parameter copies as the record, not the number", async () => {
  // The capture rebinds `n` in the branch scope; the inherited typed scalar must
  // not win the later copy by name (inline prompt, and a named prompt whose
  // capture is copied back from its own scope).
  const r = await runTests(`import "m.jh" as m

test "shadow" {
  mock prompt "{\\"a\\":\\"hi\\"}"
  const s = m.shadow(3)
  expect_equal s "{\\"v\\":{\\"a\\":\\"hi\\"}}"
  const t = m.shadow_named(3)
  expect_equal t "{\\"v\\":{\\"a\\":\\"hi\\"}}"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ shadow\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});

test("jaiph test: a nested prompt's parameter shadows an enclosing record and an absent optional", async () => {
  const r = await runTests(`import "m.jh" as m

test "prompt params" {
  mock prompt {
    /got text here/ => "ok"
    _ => "stale"
  }
  const out = m.prompt_shadow()
  expect_equal out "ok"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ prompt params\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});
