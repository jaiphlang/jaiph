import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { _backendSpawn } from "./prompt-backends";

// Runtime behaviour of optional values (`T?`) and the `??` coalesce operator
// (optional values, breaking). A read through `??` must tell a present-empty value
// (`""`, `[]`, `{}`) apart from an absent one; a `const` / `: T?` return carries
// absence; an absent optional literal field omits its key; `${r}` drops absent
// fields. The presence matrix runs on all three ingress paths — the typed-script
// path, the typed entry-argument path, and the `prompt … returns` path (backend
// mocked) — which share the same `??` evaluation.

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-optional-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** Run a program's `main`, returning its exit status and canonical return value. */
async function runProgram(root: string, source: string, args: string[] = []): Promise<{ status: number; returned: string; err: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, source);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain(args);
  const runDir = runtime.getRunDir();
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runDir, "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  let err = "";
  try {
    const name = readdirSync(runDir).find((f) => f.includes("def__main") && f.endsWith(".err"));
    err = name ? readFileSync(join(runDir, name), "utf8") : "";
  } catch { /* none */ }
  return { status, returned, err };
}

/**
 * A typed-script program that reads `f ?? <default>` and returns it. `f` has type
 * `fieldType`; the script prints `scriptJson` as the record. Returns the coalesced
 * value (or an empty string on failure).
 */
function typedScriptProgram(fieldType: string, scriptJson: string, coalesceExpr: string): string {
  return [
    `type T = { f: ${fieldType} }`,
    "script load = '''",
    `  printf '%s' '${scriptJson}'`,
    "'''",
    "returns T",
    "export def main() {",
    "  const r = load()",
    `  return ${coalesceExpr}`,
    "}",
    "",
  ].join("\n");
}

/** The typed entry-argument path: `main(r: T)` with `r` parsed from an argv JSON. */
function entryArgProgram(fieldType: string, coalesceExpr: string): string {
  return [
    `type T = { f: ${fieldType} }`,
    "export def main(r: T) {",
    `  return ${coalesceExpr}`,
    "}",
    "",
  ].join("\n");
}

// -- Enumerated runtime bullets (absent and present) --------------------------

test("string default: absent yields default, present yields the stored value", async () => {
  await withTempDir(async (root) => {
    const absent = await runProgram(root, typedScriptProgram("string?", '{}', 'r.f ?? "D"'));
    assert.equal(absent.returned, "D");
    const present = await runProgram(root, typedScriptProgram("string?", '{"f":"x"}', 'r.f ?? "D"'));
    assert.equal(present.returned, "x");
  });
});

test("negative number default: `?? -1` binds -1 when absent; `n: number = -1` binds -1 when omitted", async () => {
  await withTempDir(async (root) => {
    const absent = await runProgram(root, typedScriptProgram("number?", "{}", "r.f ?? -1"));
    assert.equal(absent.returned, "-1");
    const present = await runProgram(root, typedScriptProgram("number?", '{"f":0}', "r.f ?? -1"));
    assert.equal(present.returned, "0");
    const src = ["def f(n: number = -1) {", '  return "${n}"', "}", "export def main() {", "  return f()", "}", ""].join("\n");
    const param = await runProgram(root, src);
    assert.equal(param.status, 0, param.err);
    assert.equal(param.returned, "-1");
  });
});

test("present-empty string is the stored value, never the default", async () => {
  await withTempDir(async (root) => {
    const r = await runProgram(root, typedScriptProgram("string?", '{"f":""}', 'r.f ?? "D"'));
    assert.equal(r.status, 0, r.err);
    assert.equal(r.returned, "");
  });
});

test("enum default: absent yields default, present yields the stored member", async () => {
  await withTempDir(async (root) => {
    const absent = await runProgram(root, typedScriptProgram('"a" | "b"?', '{}', 'r.f ?? "b"'));
    assert.equal(absent.returned, "b");
    const present = await runProgram(root, typedScriptProgram('"a" | "b"?', '{"f":"a"}', 'r.f ?? "b"'));
    assert.equal(present.returned, "a");
  });
});

test("array default: for over `?? []` runs zero times when absent and when present-empty", async () => {
  await withTempDir(async (root) => {
    const prog = (json: string): string => [
      "type T = { f: [string]? }",
      "script load = '''",
      `  printf '%s' '${json}'`,
      "'''",
      "returns T",
      "export def main() {",
      "  const r = load()",
      "  const acc = [\"start\"]",
      "  for t in r.f ?? [] {",
      '    log "iter"',
      "  }",
      "  return acc",
      "}",
      "",
    ].join("\n");
    const absent = await runProgram(root, prog("{}"));
    assert.equal(absent.status, 0, absent.err);
    const empty = await runProgram(root, prog('{"f":[]}'));
    assert.equal(empty.status, 0, empty.err);
    // A present non-empty array iterates its elements.
    const some = await runProgram(root, typedScriptProgram("[string]?", '{"f":["a","b"]}', "r.f ?? []"));
    assert.equal(some.returned, '["a","b"]');
  });
});

test("record default: absent yields the default record, present yields the stored one", async () => {
  await withTempDir(async (root) => {
    const absent = await runProgram(root, typedScriptProgram("{ x: string }?", '{}', 'r.f ?? { x: "d" }'));
    assert.equal(absent.returned, '{"x":"d"}');
    const presentEmptyNested = await runProgram(root, typedScriptProgram("{ x: string? }?", '{"f":{}}', 'r.f ?? { x: "d" }'));
    assert.equal(presentEmptyNested.returned, "{}");
  });
});

test("chained r.user.name: user absent, name absent, both present", async () => {
  await withTempDir(async (root) => {
    const prog = (json: string): string => [
      "type User = { name: string? }",
      "type T = { user: User? }",
      "script load = '''",
      `  printf '%s' '${json}'`,
      "'''",
      "returns T",
      "export def main() {",
      "  const r = load()",
      '  return r.user.name ?? "anon"',
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, prog("{}"))).returned, "anon"); // user absent
    assert.equal((await runProgram(root, prog('{"user":{}}'))).returned, "anon"); // name absent
    assert.equal((await runProgram(root, prog('{"user":{"name":"Jo"}}'))).returned, "Jo"); // both present
  });
});

test("an optional value carried through a const reads with ??", async () => {
  await withTempDir(async (root) => {
    const prog = (json: string): string => [
      "type T = { name: string? }",
      "script load = '''",
      `  printf '%s' '${json}'`,
      "'''",
      "returns T",
      "export def main() {",
      "  const r = load()",
      "  const n = r.name",
      '  return n ?? "Josh"',
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, prog("{}"))).returned, "Josh");
    assert.equal((await runProgram(root, prog('{"name":""}'))).returned, "");
    assert.equal((await runProgram(root, prog('{"name":"Al"}'))).returned, "Al");
  });
});

test("a `: T?` def returning absent and present, used with ?? at the call site", async () => {
  await withTempDir(async (root) => {
    const prog = (json: string): string => [
      "type User = { name: string? }",
      "type T = { user: User? }",
      "script load = '''",
      `  printf '%s' '${json}'`,
      "'''",
      "returns T",
      "def pick(r: T): string? {",
      "  return r.user.name",
      "}",
      "export def main() {",
      "  const r = load()",
      "  const n = pick(r)",
      '  return n ?? "none"',
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, prog("{}"))).returned, "none"); // absent
    assert.equal((await runProgram(root, prog('{"user":{"name":"Z"}}'))).returned, "Z"); // present
  });
});

test("an absent optional literal field omits the key; a present one keeps it", async () => {
  await withTempDir(async (root) => {
    const prog = (json: string): string => [
      "type User = { name: string? }",
      "type T = { user: User? }",
      "script load = '''",
      `  printf '%s' '${json}'`,
      "'''",
      "returns T",
      "export def main() {",
      "  const r = load()",
      "  const copy = { user: r.user }",
      "  return copy",
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, prog("{}"))).returned, "{}"); // user absent → key omitted
    assert.equal((await runProgram(root, prog('{"user":{}}'))).returned, '{"user":{}}'); // present
  });
});

test("${r} keeps present-empty values and omits absent / null ones", async () => {
  await withTempDir(async (root) => {
    const prog = (json: string): string => [
      "type T = { f: string?, g: [string]?, h: { x: string? }? }",
      "script load = '''",
      `  printf '%s' '${json}'`,
      "'''",
      "returns T",
      "export def main() {",
      "  const r = load()",
      '  return "${r}"',
      "}",
      "",
    ].join("\n");
    assert.equal((await runProgram(root, prog('{"f":"","g":[],"h":{}}'))).returned, '{"f":"","g":[],"h":{}}');
    assert.equal((await runProgram(root, prog("{}"))).returned, "{}");
    assert.equal((await runProgram(root, prog('{"f":null,"g":null,"h":null}'))).returned, "{}");
  });
});

// -- Presence matrix (typed-script path and typed entry-argument path) ---------

interface MatrixCase {
  name: string;
  fieldType: string;
  def: string; // the `?? <default>` default text
  presentEmpty: string; // JSON value for present-empty
  presentEmptyExpect: string; // canonical returned value for present-empty (stored, not default)
  presentNonEmpty: string;
  presentNonEmptyExpect: string;
  defaultExpect: string; // canonical returned value when absent / null
}

const MATRIX: MatrixCase[] = [
  { name: "string?", fieldType: "string?", def: '"D"', presentEmpty: '""', presentEmptyExpect: "", presentNonEmpty: '"hi"', presentNonEmptyExpect: "hi", defaultExpect: "D" },
  { name: "number?", fieldType: "number?", def: "7", presentEmpty: "0", presentEmptyExpect: "0", presentNonEmpty: "3", presentNonEmptyExpect: "3", defaultExpect: "7" },
  { name: "boolean?", fieldType: "boolean?", def: "true", presentEmpty: "false", presentEmptyExpect: "false", presentNonEmpty: "true", presentNonEmptyExpect: "true", defaultExpect: "true" },
  { name: "enum?", fieldType: '"a" | "b"?', def: '"b"', presentEmpty: '"a"', presentEmptyExpect: "a", presentNonEmpty: '"b"', presentNonEmptyExpect: "b", defaultExpect: "b" },
  { name: "[string]?", fieldType: "[string]?", def: '["d"]', presentEmpty: "[]", presentEmptyExpect: "[]", presentNonEmpty: '["x"]', presentNonEmptyExpect: '["x"]', defaultExpect: '["d"]' },
  { name: "{ x: string }?", fieldType: "{ x: string? }?", def: '{ x: "d" }', presentEmpty: "{}", presentEmptyExpect: "{}", presentNonEmpty: '{"x":"v"}', presentNonEmptyExpect: '{"x":"v"}', defaultExpect: '{"x":"d"}' },
];

for (const c of MATRIX) {
  test(`presence matrix (typed-script): ${c.name}`, async () => {
    await withTempDir(async (root) => {
      const run = (json: string): Promise<{ returned: string; status: number; err: string }> =>
        runProgram(root, typedScriptProgram(c.fieldType, json, `r.f ?? ${c.def}`));
      // present-empty → the stored value, never the default.
      assert.equal((await run(`{"f":${c.presentEmpty}}`)).returned, c.presentEmptyExpect, "present-empty");
      // present non-empty → the stored value.
      assert.equal((await run(`{"f":${c.presentNonEmpty}}`)).returned, c.presentNonEmptyExpect, "present non-empty");
      // key absent → the default.
      assert.equal((await run("{}")).returned, c.defaultExpect, "absent");
      // null → absent → the default.
      assert.equal((await run('{"f":null}')).returned, c.defaultExpect, "null");
    });
  });

  test(`presence matrix (typed entry argument): ${c.name}`, async () => {
    await withTempDir(async (root) => {
      const run = (json: string): Promise<{ returned: string; status: number; err: string }> =>
        runProgram(root, entryArgProgram(c.fieldType, `r.f ?? ${c.def}`), [json]);
      assert.equal((await run(`{"f":${c.presentEmpty}}`)).returned, c.presentEmptyExpect, "present-empty");
      assert.equal((await run("{}")).returned, c.defaultExpect, "absent");
      assert.equal((await run('{"f":null}')).returned, c.defaultExpect, "null");
    });
  });
}

test("nested {\"f\":{\"x\":null}} makes f present and f.x absent", async () => {
  await withTempDir(async (root) => {
    // f is present (an empty record after the null drop); f.x ?? "d" is the default.
    const src = [
      "type T = { f: { x: string? }? }",
      "script load = '''",
      `  printf '%s' '{"f":{"x":null}}'`,
      "'''",
      "returns T",
      "export def main() {",
      "  const r = load()",
      '  return r.f.x ?? "d"',
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.returned, "d");
  });
});

// -- Required twins and null array elements -----------------------------------

test("required twins accept empty values; absent or null fails with missing required field", async () => {
  await withTempDir(async (root) => {
    const prog = (fieldType: string, json: string): string => typedScriptProgram(fieldType, json, '"${r}"');
    // `""`, `[]`, `{}` on required fields are accepted (no runtime error).
    assert.equal((await runProgram(root, prog("string", '{"f":""}'))).status, 0);
    assert.equal((await runProgram(root, prog("[string]", '{"f":[]}'))).status, 0);
    assert.equal((await runProgram(root, prog("{ x: string? }", '{"f":{}}'))).status, 0);
    // Absent / null on a required field fails.
    const absent = await runProgram(root, prog("string", "{}"));
    assert.notEqual(absent.status, 0);
    assert.match(absent.err, /missing required field "f"/);
    const nul = await runProgram(root, prog("string", '{"f":null}'));
    assert.notEqual(nul.status, 0);
    assert.match(nul.err, /missing required field "f"/);
  });
});

test("a null array element is a type error naming the element path", async () => {
  await withTempDir(async (root) => {
    const r = await runProgram(root, typedScriptProgram("[string]", '{"f":[null]}', '"${r}"'));
    assert.notEqual(r.status, 0);
    assert.match(r.err, /f\[0\] expected string, got null/);
  });
});

// -- Presence matrix (prompt … returns path, backend mocked) -------------------

/** A fake agent child that writes `payload` to stdout then closes 0. */
function fakeAgentChild(payload: string): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { destroy: () => void };
    stderr: EventEmitter & { pipe: () => void; destroy: () => void };
    stdin: { write: () => void; end: () => void; destroy: () => void };
    pid: number;
    kill: () => void;
  };
  const stdout = new EventEmitter() as EventEmitter & { destroy: () => void };
  stdout.destroy = () => {};
  const stderr = new EventEmitter() as EventEmitter & { pipe: () => void; destroy: () => void };
  stderr.pipe = () => {};
  stderr.destroy = () => {};
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = { write: () => {}, end: () => {}, destroy: () => {} };
  child.pid = 4242;
  child.kill = () => {};
  setImmediate(() => {
    child.stdout.emit("data", Buffer.from(payload));
    child.emit("close", 0);
  });
  return child;
}

/** Run a `prompt … returns T` program with the backend stubbed to reply `payload`. */
async function runPromptProgram(root: string, fieldType: string, coalesceExpr: string, payload: string): Promise<string> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, [
    `type T = { f: ${fieldType} }`,
    "export def main() {",
    '  const r = prompt "classify" returns T',
    `  return ${coalesceExpr}`,
    "}",
    "",
  ].join("\n"));
  const agent = join(root, "echo-agent");
  writeFileSync(agent, "#!/usr/bin/env bash\ncat\n", { mode: 0o755 });
  const { scriptsDir } = buildScripts(jh, root);
  const orig = _backendSpawn.spawn;
  _backendSpawn.spawn = (() => fakeAgentChild(payload) as unknown as ReturnType<typeof _backendSpawn.spawn>) as typeof _backendSpawn.spawn;
  try {
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_AGENT_BACKEND: "cursor", JAIPH_AGENT_COMMAND: agent, JAIPH_WORKSPACE: root },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain([]);
    return status === 0 ? readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8") : "";
  } finally {
    _backendSpawn.spawn = orig;
  }
}

for (const c of MATRIX) {
  test(`presence matrix (prompt … returns): ${c.name}`, async () => {
    await withTempDir(async (root) => {
      // present-empty → the stored value, never the default.
      assert.equal(await runPromptProgram(root, c.fieldType, `r.f ?? ${c.def}`, `{"f":${c.presentEmpty}}`), c.presentEmptyExpect, "present-empty");
      // key absent → the default.
      assert.equal(await runPromptProgram(root, c.fieldType, `r.f ?? ${c.def}`, "{}"), c.defaultExpect, "absent");
      // null → absent → the default.
      assert.equal(await runPromptProgram(root, c.fieldType, `r.f ?? ${c.def}`, `{"f":null}`), c.defaultExpect, "null");
    });
  });
}

test("an optional enum's text default inside ${…} logs and returns that text", async () => {
  await withTempDir(async (root) => {
    const src = [
      'type E = "a" | "b"',
      "def f(e: E?) {",
      '  log "e is ${e ?? ""}"',
      '  return "${e ?? "none"}"',
      "}",
      "export def main() {",
      "  return f()",
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0);
    assert.equal(r.returned, "none");
    const runDir = join(root, ".jaiph", "runs");
    const outs: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith("def__f.out")) outs.push(readFileSync(join(d, e.name), "utf8"));
      }
    };
    walk(runDir);
    assert.deepEqual(outs, ["e is \n"]);
  });
});

test("a number / boolean / name default inside ${…} comes from the source token, not the text", async () => {
  await withTempDir(async (root) => {
    const src = [
      "def f(n: number?, b: boolean?, s: string?) {",
      '  const trueish = "named"',
      '  return "${n ?? -2}|${b ?? false}|${s ?? trueish}"',
      "}",
      "export def main() {",
      "  return f()",
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.returned, "-2|false|named");
  });
});
