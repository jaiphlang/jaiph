import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTestFile } from "./node-test-runner";
import { buildScriptsFromGraph, collectDiagnostics, loadModuleGraph } from "../../transpiler";
import type { TestBlockDef } from "../../types";

// Typed values in `*.test.jh` steps: record / array call arguments, field-path
// bindings, and canonical captures, checked and run like a def body.

const AGENTS = `type Reading = { provider: string, logged_in: boolean }
type Tiers = { deep: string, fast: string }
type Choice = { ok: boolean, why: string, tiers: Tiers, picks: [string], note: string?, count: number? }
type Plan = { owner: Reading, tiers: Tiers }

export def has_capacity(readings: [Reading]): Choice {
  const names = [r.provider for r in readings]
  return { ok: true, why: "", tiers: { deep: "claude", fast: "codex" }, picks: names }
}

export def plan_owner(plan: Plan): string {
  return plan.owner.provider
}

export def echo(t) {
  return t
}

script load_choice = '''
printf '%s\\n' '{"ok": true, "why": "", "tiers": {"deep": "claude", "fast": "codex"}, "picks": ["claude"]}'
'''
returns Choice

export def scripted(): Choice {
  return load_choice()
}

export def body_text() {
  const r = has_capacity([{ provider: "claude", logged_in: true }])
  return "\${r}"
}
`;

const CANONICAL = '{"ok":true,"why":"","tiers":{"deep":"claude","fast":"codex"},"picks":["claude"]}';

/** Write `agents.jh` plus `t.test.jh` (`testSrc`) into a fresh dir. */
function setup(testSrc: string): string {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-typed-test-"));
  writeFileSync(join(dir, "agents.jh"), AGENTS);
  writeFileSync(join(dir, "t.test.jh"), testSrc);
  return dir;
}

/** Compile diagnostics of `t.test.jh` as `line:col message`, sorted. */
function diagnostics(testSrc: string): string[] {
  const dir = setup(testSrc);
  try {
    const graph = loadModuleGraph(join(dir, "t.test.jh"), dir);
    return collectDiagnostics(graph)
      .sorted()
      .map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Compile (must be clean) and run `t.test.jh` (or `blocks`); exit code and plain stdout. */
async function run(testSrc: string, blocks?: TestBlockDef[]): Promise<{ code: number; out: string; raw: string }> {
  const dir = setup(testSrc);
  const outDir = mkdtempSync(join(tmpdir(), "jaiph-typed-build-"));
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  try {
    const graph = loadModuleGraph(join(dir, "t.test.jh"), dir);
    if (!blocks) assert.deepEqual(collectDiagnostics(graph).formatLines(), []);
    const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
    // The runner writes strings; the node:test reporter's own Buffer frames pass through.
    process.stdout.write = ((s: string | Uint8Array): boolean => {
      if (typeof s !== "string") return orig(s);
      chunks.push(s);
      return true;
    }) as typeof process.stdout.write;
    const tests = blocks ?? graph.modules.get(graph.entryFile)!.ast.tests ?? [];
    const code = await runTestFile(graph, dir, scriptsDir, tests);
    // The runner always writes bold / reset codes; strip them, then mask the timing.
    const plain = chunks.join("").replace(/\x1b\[[0-9;]*m/g, "");
    return { code, out: plain.replace(/ \d+s\n/g, " <time>\n"), raw: chunks.join("") };
  } finally {
    process.stdout.write = orig;
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
}

test("typed test args: one-line, nested-record and multi-line literals run like a def-body call", async () => {
  const { code, out } = await run(`import "agents.jh" as agents

test "typed args" {
  const one = agents.has_capacity([{ provider: "claude", logged_in: true }])
  expect_equal one "${CANONICAL.replace(/"/g, '\\"')}"
  const multi = agents.has_capacity([
    { provider: "claude", logged_in: true },
    { provider: "codex", logged_in: false },
  ])
  expect_contain multi "\\"picks\\":[\\"claude\\",\\"codex\\"]"
  const owner = agents.plan_owner({ owner: { provider: "codex", logged_in: true }, tiers: { deep: "a", fast: "b" } })
  expect_equal owner "codex"
}
`);
  assert.equal(out, "testing t.test.jh\n  ▸ typed args\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(code, 0);
});

test("typed test args: a mismatching literal and a string argument are E_VALIDATE at compile time", () => {
  assert.deepEqual(
    diagnostics(`import "agents.jh" as agents

test "bad args" {
  const a = agents.has_capacity([{ provider: "claude", logged_in: "yes" }])
  const b = agents.has_capacity([
    { provider: 1, logged_in: true },
  ])
  const c = agents.has_capacity("[{\\"provider\\":\\"claude\\",\\"logged_in\\":true}]")
  const d = agents.plan_owner("{}")
}
`),
    [
      '4:3 E_VALIDATE argument "readings" of "has_capacity" is not assignable to [Reading]: [0].logged_in: expected boolean, got string',
      '5:3 E_VALIDATE argument "readings" of "has_capacity" is not assignable to [Reading]: [0].provider: expected string, got number',
      '8:3 E_VALIDATE argument "readings" of "has_capacity" is not assignable to [Reading]: expected an array, got string',
      '9:3 E_VALIDATE argument "plan" of "plan_owner" is Plan, got string; text becomes a record only through a prompt or script that declares returns Plan',
    ],
  );
});

test("field-path bindings: nested, indexed, .length, optional with ??, and a record read reused", async () => {
  const { code, out } = await run(`import "agents.jh" as agents

test "field reads" {
  const out = agents.has_capacity([{ provider: "claude", logged_in: true }, { provider: "codex", logged_in: true }])
  const deep = out.tiers.deep
  expect_equal deep "claude"
  const tiers = out.tiers
  expect_equal tiers "{\\"deep\\":\\"claude\\",\\"fast\\":\\"codex\\"}"
  const fast = tiers.fast
  expect_equal fast "codex"
  const second = out.picks[1] ?? "none"
  expect_equal second "codex"
  const third = out.picks[2] ?? "none"
  expect_equal third "none"
  const n = out.picks.length
  expect_equal n "2"
  const note = out.note ?? "no note"
  expect_equal note "no note"
  const ok = out.ok
  expect_equal ok "true"
}
`);
  assert.equal(out, "testing t.test.jh\n  ▸ field reads\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(code, 0);
});

test("field-path bindings: a negative number ?? default binds when the field is absent", async () => {
  const { code, out } = await run(`import "agents.jh" as agents

test "negative default" {
  const out = agents.has_capacity([{ provider: "claude", logged_in: true }])
  const count = out.count ?? -1
  expect_equal count "-1"
  const frac = out.count ?? -0.5
  expect_equal frac "-0.5"
}
`);
  assert.equal(out, "testing t.test.jh\n  ▸ negative default\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(code, 0);
});

test("field-path bindings: unknown field, optional without ??, and a string base are E_VALIDATE", () => {
  assert.deepEqual(
    diagnostics(`import "agents.jh" as agents

test "bad reads" {
  const out = agents.has_capacity([{ provider: "claude", logged_in: true }])
  const a = out.tiers.nope
  const b = out.note
  const c = out.picks[0]
  const s = agents.echo("x")
  const d = s.field
  const e = missing.field
}
`),
    [
      '5:3 E_VALIDATE ${out.tiers.nope}: field "nope" is not defined on Tiers for "out.tiers"; available fields: deep, fast',
      '6:3 E_VALIDATE "out.note" is optional; write out.note ?? <default>',
      '7:3 E_VALIDATE "out.picks[0]" is optional; write out.picks[0] ?? <default>',
      '9:3 E_VALIDATE ${s.field}: "s" is not a typed prompt capture; dot notation requires a prompt with "returns" schema',
      '10:3 E_VALIDATE ${missing.field}: "missing" is not a typed prompt capture; dot notation requires a prompt with "returns" schema',
    ],
  );
});

// `scripted` returns a typed script's spaced JSON stdout: its capture is still canonical.
test("a captured record's text equals the def body's ${r}; expect_equal between equal captures passes", async () => {
  const { code, out } = await run(`import "agents.jh" as agents

test "canonical" {
  const out = agents.has_capacity([{ provider: "claude", logged_in: true }])
  const body = agents.body_text()
  expect_equal out body
  const scripted = agents.scripted()
  expect_equal scripted body
  const again = agents.has_capacity([{ provider: "claude", logged_in: false }])
  expect_equal out again
}
`);
  assert.equal(out, "testing t.test.jh\n  ▸ canonical\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(code, 0);
});

test("expect_equal between two different captures prints both values, long ones shortened", async () => {
  const long = "a".repeat(250);
  const { code, out } = await run(`import "agents.jh" as agents

test "differ" {
  const a = agents.has_capacity([{ provider: "claude", logged_in: true }])
  const b = agents.has_capacity([{ provider: "codex", logged_in: true }])
  expect_equal a b
}

test "long" {
  const l = agents.echo("${long}")
  expect_equal l "short"
}
`);
  const codex = CANONICAL.replace('["claude"]', '["codex"]');
  assert.equal(
    out,
    [
      "testing t.test.jh",
      "  ▸ differ",
      "  ✗ expect_equal failed: <time>",
      `    - ${codex}`,
      `    + ${CANONICAL}`,
      "",
      "  ▸ long",
      "  ✗ expect_equal failed: <time>",
      "    - short",
      `    + ${"a".repeat(200)}… (250 chars)`,
      "",
      "",
      "",
      "✗ 2 / 2 test(s) failed",
      "  - differ",
      "  - long",
      "",
    ].join("\n"),
  );
  assert.equal(code, 1);
});

test("a bare identifier argument passes a module-level or test-block const's value", async () => {
  const { code, out } = await run(`import "agents.jh" as agents

const sample = "Current week (all models): 1% used"

test "consts" {
  const t = agents.echo(sample)
  expect_equal t "Current week (all models): 1% used"
  const local = "local, value"
  const u = agents.echo(local)
  expect_equal u "local, value"
}
`);
  assert.equal(out, "testing t.test.jh\n  ▸ consts\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(code, 0);
});

test("an unknown bare identifier argument is E_VALIDATE, never passed as its own name", () => {
  assert.deepEqual(
    diagnostics(`import "agents.jh" as agents

test "unknown" {
  const t = agents.echo(sample)
}
`),
    ['4:3 E_VALIDATE unknown identifier "sample" used as bare argument; declare it with "const", use a capture, or add a def parameter'],
  );
});

test("a call that fails before its first step says why", async () => {
  const loc = { line: 3, col: 3 };
  const { code, out } = await run(`import "agents.jh" as agents\n`, [
    {
      description: "bad arg",
      loc,
      steps: [{ type: "test_run_def", defRef: "agents.has_capacity", args: [{ kind: "literal", raw: '"not json"' }], loc }],
    },
  ]);
  assert.equal(
    out,
    [
      "testing t.test.jh",
      "  ▸ bad arg",
      '  ✗ def exited with status 1: argument "readings": expected an array, got "not json" <time>',
      "",
      "✗ 1 / 1 test(s) failed",
      "  - bad arg",
      "",
    ].join("\n"),
  );
  assert.equal(code, 1);
});

test("a step calls a script declared in the test file, plain or typed, like a def body", async () => {
  const { code, out } = await run(`type R = { name: string }
script mk = 'printf hi'
script mk_typed = 'printf "{\\"name\\": \\"hi\\"}"' returns R

test "plain" {
  const r = mk()
  expect_equal r "hi"
}

test "typed" {
  const r = mk_typed()
  const n = r.name
  expect_equal n "hi"
  expect_equal r "{\\"name\\":\\"hi\\"}"
}
`);
  assert.equal(out, "testing t.test.jh\n  ▸ plain\n  ✓ <time>\n  ▸ typed\n  ✓ <time>\n✓ 2 test(s) passed\n");
  assert.equal(code, 0);
});

test("a step that fails at run time says why: stderr, typed-result check, fail message", async () => {
  const { code, out } = await run(`type R = { name: string }
script mk = 'echo partial; echo "mk broke" >&2; exit 3'
script mk_typed = 'printf "{\\"name\\": 1}"' returns R
script mk_lines = 'echo first >&2; echo second >&2; exit 2'

def through_def() {
  return mk()
}

def refuses() {
  fail "no capacity left"
}

test "plain" {
  const r = mk()
}

test "typed" {
  const r = mk_typed()
}

test "def" {
  through_def()
}

test "fail" {
  const r = refuses()
}

test "lines" {
  mk_lines()
}
`);
  assert.equal(
    out,
    [
      "testing t.test.jh",
      "  ▸ plain",
      "  ✗ script exited with status 3: mk broke <time>",
      "  ▸ typed",
      `  ✗ script exited with status 1: script "mk_typed" returns R: name expected string, got number <time>`,
      "  ▸ def",
      "  ✗ def exited with status 3: mk broke <time>",
      "  ▸ fail",
      "  ✗ def exited with status 1: no capacity left <time>",
      "  ▸ lines",
      "  ✗ script exited with status 2: <time>",
      "    first",
      "    second",
      "",
      "",
      "",
      "✗ 5 / 5 test(s) failed",
      "  - plain",
      "  - typed",
      "  - def",
      "  - fail",
      "  - lines",
      "",
    ].join("\n"),
  );
  assert.equal(code, 1);
});

test("a failure reason is not coloured as a diff, and a huge line is cut", async () => {
  const noColor = process.env.NO_COLOR;
  delete process.env.NO_COLOR;
  try {
    const { code, out, raw } = await run(`script listy = 'printf -- "- item\\n+ added\\n" >&2; exit 1'
script wide = 'printf "%0300d\\n" 0 >&2; exit 1'

test "listy" {
  listy()
}

test "wide" {
  wide()
}
`);
    assert.equal(code, 1);
    // An expect_equal diff colours "- " dim and "+ " red; stderr text must stay plain.
    assert.ok(raw.includes("    - item\n") && raw.includes("    + added\n"), raw);
    assert.match(out, /✗ script exited with status 1: 0{200}… \(300 chars\) <time>/);
  } finally {
    if (noColor !== undefined) process.env.NO_COLOR = noColor;
  }
});

test("a long failure reason keeps its last 20 lines", async () => {
  const { code, out } = await run(`script noisy = 'seq 1 25 >&2; exit 1'

test "noisy" {
  noisy()
}
`);
  const tail = Array.from({ length: 20 }, (_, i) => `    ${i + 6}`);
  assert.equal(
    out,
    ["testing t.test.jh", "  ▸ noisy", "  ✗ script exited with status 1: <time>", "    … (5 earlier lines)", ...tail, "", "", "", "✗ 1 / 1 test(s) failed", "  - noisy", ""].join("\n"),
  );
  assert.equal(code, 1);
});
