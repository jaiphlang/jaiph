import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTestFile } from "./node-test-runner";
import { loadModuleGraph, buildScriptsFromGraph, collectDiagnostics } from "../../transpiler";
import { parsejaiph } from "../../parser";
import type { SourceLoc, TestBlockDef } from "../../types";

const loc: SourceLoc = { line: 1, col: 1 };

/**
 * Write `files` into `dir`, parse `entry` as a `*.test.jh` module, and run its
 * test blocks through the real runner, capturing stdout. Returns the exit code
 * and the captured output so a test can assert both pass/fail and the message.
 * This drives mocks through the same path as `jaiph test`, so source lines flow
 * into typed-mock failure messages.
 */
async function runJhTest(
  dir: string,
  files: Record<string, string>,
  entry: string,
  /** Run these blocks instead of the entry's own (an unchecked run of a block the compiler rejects). */
  blocks?: TestBlockDef[],
): Promise<{ code: number; out: string }> {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  const graph = loadModuleGraph(join(dir, entry), dir);
  const ast = graph.modules.get(graph.entryFile)!.ast;
  const outDir = mkdtempSync(join(tmpdir(), "jaiph-jh-build-"));
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string | Uint8Array): boolean => {
    chunks.push(typeof s === "string" ? s : Buffer.from(s).toString());
    return true;
  }) as typeof process.stdout.write;
  try {
    const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
    const code = await runTestFile(graph, dir, scriptsDir, blocks ?? ast.tests ?? []);
    return { code, out: chunks.join("") };
  } finally {
    process.stdout.write = orig;
    rmSync(outDir, { recursive: true, force: true });
  }
}

/** 1-based line of the first source line containing `needle` (for `at line N` assertions). */
function lineOf(content: string, needle: string): number {
  return content.split("\n").findIndex((l) => l.includes(needle)) + 1;
}

test("multiple test blocks with test_run_def share a single graph build", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-cache-test-"));
  const scriptsDir = join(dir, "scripts");
  mkdirSync(scriptsDir, { recursive: true });

  try {
    const testFile = join(dir, "multi.test.jh");
    writeFileSync(
      testFile,
      `def greet() {
  log "hello"
}

test "block A" {
  greet()
}

test "block B" {
  greet()
}
`,
    );

    // Run two blocks that each invoke test_run_def.
    // Before this change, buildRuntimeGraph would be called once per
    // test_run_def step (2 calls). After caching, it is called once.
    // We verify behavioral correctness: both blocks pass with the shared graph.
    const exitCode = await runTestFile(loadModuleGraph(testFile, dir), dir, scriptsDir, [
      {
        description: "block A", loc,
        steps: [{ type: "test_run_def" as const, defRef: "greet", args: [], loc }],
      },
      {
        description: "block B", loc,
        steps: [{ type: "test_run_def" as const, defRef: "greet", args: [], loc }],
      },
    ]);

    assert.equal(exitCode, 0, "both blocks should pass with shared graph");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test runner resolves `const` bindings inside `mock prompt <ident>` and `expect_equal var <ident>`", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-const-binding-"));
  const scriptsDir = join(dir, "scripts");
  mkdirSync(scriptsDir, { recursive: true });

  try {
    const testFile = join(dir, "consts.test.jh");
    writeFileSync(
      testFile,
      `def ask() {
  const r = prompt "say hi"
  return r
}

test "const drives mock and expect" {
  const expected = "Hello Alice!"
  mock prompt expected
  const response = ask()
  expect_equal response expected
}
`,
    );

    const exitCode = await runTestFile(loadModuleGraph(testFile, dir), dir, scriptsDir, [
      {
        description: "const drives mock and expect", loc,
        steps: [
          { type: "test_const" as const, name: "expected", value: "Hello Alice!", loc },
          { type: "test_mock_prompt" as const, response: "", responseVar: "expected", loc },
          { type: "test_run_def" as const, captureName: "response", defRef: "ask", args: [], loc },
          {
            type: "test_expect_equal" as const,
            variable: "response",
            expected: "",
            expectedVar: "expected",
            loc,
          },
        ],
      },
    ]);

    assert.equal(exitCode, 0, "test should pass when const value flows into mock and expect_equal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test runner reports a clear error when an expect_* step references an undefined const", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-undefined-const-"));
  const scriptsDir = join(dir, "scripts");
  mkdirSync(scriptsDir, { recursive: true });

  try {
    const testFile = join(dir, "missing.test.jh");
    writeFileSync(
      testFile,
      `def noop() {
  return "v"
}

test "undefined const ref" {
  const response = noop()
  expect_equal response missing
}
`,
    );

    const exitCode = await runTestFile(loadModuleGraph(testFile, dir), dir, scriptsDir, [
      {
        description: "undefined const ref", loc,
        steps: [
          { type: "test_run_def" as const, captureName: "response", defRef: "noop", args: [], loc },
          {
            type: "test_expect_equal" as const,
            variable: "response",
            expected: "",
            expectedVar: "missing",
            loc,
          },
        ],
      },
    ]);

    assert.notEqual(exitCode, 0, "test should fail when referencing an undefined const");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test runner rejects bare `response` reference when `run` was not captured (no implicit binding)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-no-implicit-response-"));
  const scriptsDir = join(dir, "scripts");
  mkdirSync(scriptsDir, { recursive: true });

  try {
    const testFile = join(dir, "no_implicit.test.jh");
    writeFileSync(
      testFile,
      `def greet(name) {
  return "hello \${name}"
}

test "no implicit response" {
  greet("world")
  expect_equal response "hello world"
}
`,
    );

    const exitCode = await runTestFile(loadModuleGraph(testFile, dir), dir, scriptsDir, [
      {
        description: "no implicit response", loc,
        steps: [
          { type: "test_run_def" as const, defRef: "greet", args: [{ kind: "literal" as const, raw: "\"world\"" }], loc },
          { type: "test_expect_equal" as const, variable: "response", expected: "hello world", loc },
        ],
      },
    ]);

    assert.notEqual(
      exitCode,
      0,
      "test should fail because `response` was never captured — there is no implicit alias",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// === typed-records 8/11: mock validation against declared types ===

// A module whose public defs exercise a typed prompt, a typed script, a typed
// def, and an untyped prompt. Mocks target each and are checked against the real
// declared shape at consumption.
const TYPED_MOCK_MODULE = `type Config = { name: string, count: number }

prompt verdict(task) = "Review \${task}" returns { status: "approve" | "reject", score: number }

script load = '''
printf '%s' '{"name":"api","count":2}'
'''
returns Config

def summary(task): Config {
  const r = prompt verdict(task)
  return { name: r.status, count: r.score }
}

export def run_verdict(task) {
  const r = prompt verdict(task)
  return "\${r.status}:\${r.score}"
}

export def run_load() {
  const c = load()
  return "\${c.name}:\${c.count}"
}

export def run_summary(task) {
  const c = summary(task)
  return "\${c.name}:\${c.count}"
}

export def untyped(task) {
  const r = prompt "Say \${task}"
  return "\${r}"
}
`;

/**
 * Replace `__MOCK_LINE__` in the test source with the 1-based line of the first
 * `mock ` step, so an `expect_contain` can assert the exact `at line N` wording.
 * The substitution is on the assertion line only, which never shifts the mock
 * line, so computing it from the pre-substituted source is correct.
 */
function withMockLine(content: string): string {
  const line = lineOf(content, "  mock ");
  return content.replace(/__MOCK_LINE__/g, String(line));
}

test("typed prompt mock: a valid response passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-typed-ok-"));
  try {
    const t = `import "m.jh" as m
test "valid" {
  mock prompt "{\\"status\\":\\"approve\\",\\"score\\":5}"
  const got = m.run_verdict("x")
  expect_equal got "approve:5"
}
`;
    const { code } = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": t }, "m.test.jh");
    assert.equal(code, 0, "a valid typed prompt mock passes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("typed prompt mock: a missing required field fails with the field path and mock line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-typed-miss-"));
  try {
    const t = withMockLine(`import "m.jh" as m
test "missing field" {
  mock prompt "{\\"status\\":\\"approve\\"}"
  const got = m.run_verdict("x") allow_failure
  expect_equal got "mock prompt at line __MOCK_LINE__: prompt response is missing required field \\"score\\""
}
`);
    const { code } = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": t }, "m.test.jh");
    assert.equal(code, 0, "failure names the field path and the exact mock line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("typed prompt mock: a pattern-arm response is validated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-typed-arm-"));
  try {
    const t = withMockLine(`import "m.jh" as m
test "arm" {
  mock prompt {
    _ => "{\\"status\\":\\"approve\\"}"
  }
  const got = m.run_verdict("x") allow_failure
  expect_equal got "mock prompt at line __MOCK_LINE__: prompt response is missing required field \\"score\\""
}
`);
    const { code } = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": t }, "m.test.jh");
    assert.equal(code, 0, "an arm response is checked against the prompt's returns type, with the block's line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("untyped prompt mock is unchanged (no validation)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-untyped-"));
  try {
    const t = `import "m.jh" as m
test "untyped" {
  mock prompt "not json at all"
  const got = m.untyped("hi")
  expect_equal got "not json at all"
}
`;
    const { code } = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": t }, "m.test.jh");
    assert.equal(code, 0, "an untyped prompt mock passes any string through");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("typed script mock: a wrong shape fails with the target and mock line, a right shape passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-script-"));
  try {
    const bad = withMockLine(`import "m.jh" as m
test "bad script mock" {
  mock script m.load() {
    printf '%s' '{"name":"api"}'
  }
  const got = m.run_load() allow_failure
  expect_equal got "mock script \\"load\\" returns Config at line __MOCK_LINE__: missing required field \\"count\\""
}
`);
    const badRun = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": bad }, "m.test.jh");
    assert.equal(badRun.code, 0, "script-mock failure names the target and the exact mock line");

    const good = `import "m.jh" as m
test "good script mock" {
  mock script m.load() {
    printf '%s' '{"name":"api","count":7}'
  }
  const got = m.run_load()
  expect_equal got "api:7"
}
`;
    const goodRun = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": good }, "m.test.jh");
    assert.equal(goodRun.code, 0, "a matching script-mock shape passes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("typed def mock: a wrong shape is E_VALIDATE at compile time, fails an unchecked run with the mock line, a right shape passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-def-"));
  try {
    const bad = withMockLine(`import "m.jh" as m
test "bad def mock" {
  mock def m.summary(task) {
    return { name: "x" }
  }
  const got = m.run_summary("t") allow_failure
  expect_equal got "mock def \\"summary\\" at line __MOCK_LINE__: missing required field \\"count\\""
}
`);
    writeFileSync(join(dir, "m.jh"), TYPED_MOCK_MODULE);
    writeFileSync(join(dir, "bad.test.jh"), bad);
    const badDiag = collectDiagnostics(loadModuleGraph(join(dir, "bad.test.jh"), dir)).formatLines();
    assert.deepEqual(badDiag, [
      `${join(dir, "bad.test.jh")}:4:5 E_VALIDATE def "m.summary" returns Config: missing required field "count"`,
    ]);

    const good = `import "m.jh" as m
test "good def mock" {
  mock def m.summary(task) {
    return { name: "x", count: 3 }
  }
  const got = m.run_summary("t")
  expect_equal got "x:3"
}
`;
    const goodRun = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": good }, "m.test.jh");
    assert.equal(goodRun.code, 0, "a matching def-mock shape passes");

    // The runtime backstop (an unchecked run): the bad block runs against the clean build.
    const badBlocks = parsejaiph(bad, join(dir, "m.test.jh")).tests ?? [];
    const badRun = await runJhTest(dir, { "m.jh": TYPED_MOCK_MODULE, "m.test.jh": good }, "m.test.jh", badBlocks);
    assert.equal(badRun.code, 0, "def-mock failure names the target and the exact mock line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A list-typed script (`returns [string]`): a test step binds its checked list and
// passes it straight to a `[string]` parameter; a `mock script` of it is checked
// against the list type.
const LIST_MODULE = `export script names = '''
printf '%s' '["a","b"]'
'''
returns [string]

export def joined(xs: [string]) {
  return "\${xs}"
}

export def run_names() {
  const xs = names()
  return joined(xs)
}
`;

test("list script: a test step passes its result straight to a [T] parameter", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-list-script-step-"));
  try {
    const t = `import "m.jh" as m
test "pass list" {
  const xs = m.names()
  const got = m.joined(xs)
  expect_equal got "[\\"a\\",\\"b\\"]"
}
`;
    const { code, out } = await runJhTest(dir, { "m.jh": LIST_MODULE, "m.test.jh": t }, "m.test.jh");
    assert.equal(code, 0, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("list script mock: an item mismatch fails naming the index, a list passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-list-script-mock-"));
  try {
    const bad = withMockLine(`import "m.jh" as m
test "bad list mock" {
  mock script m.names() {
    printf '%s' '["a", 1]'
  }
  const got = m.run_names() allow_failure
  expect_equal got "mock script \\"names\\" returns [string] at line __MOCK_LINE__: [1] expected string, got number"
}
`);
    const badRun = await runJhTest(dir, { "m.jh": LIST_MODULE, "m.test.jh": bad }, "m.test.jh");
    assert.equal(badRun.code, 0, badRun.out);

    const good = `import "m.jh" as m
test "good list mock" {
  mock script m.names() {
    printf '%s' '["z"]'
  }
  const got = m.run_names()
  expect_equal got "[\\"z\\"]"
}
`;
    const goodRun = await runJhTest(dir, { "m.jh": LIST_MODULE, "m.test.jh": good }, "m.test.jh");
    assert.equal(goodRun.code, 0, goodRun.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
