import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTestFile } from "./node-test-runner";
import { buildScriptsFromGraph, collectDiagnostics, loadModuleGraph } from "../../transpiler";

// A `mock def` body is validated as the def it replaces: its `return`s must be
// assignable to the real def's declared return type, and a bare number /
// `true` / `false` return binds its JSON value (as in any typed def).

const MODULE = `type Stat = { ok: boolean, n: number }

export def flag(): boolean {
  return true
}

export def count(): number {
  return 1
}

export def stat(): Stat {
  return { ok: false, n: 0 }
}

export def scaled(s: Stat): number {
  return s.n
}

export def label() {
  return "real"
}

export def report() {
  const f = flag()
  const c = count()
  const s = stat()
  const k = scaled(s)
  const pair = { ok: f, n: c }
  return "\${f} \${c} \${s.ok} \${s.n} \${k} \${s} \${pair}"
}
`;

/** Write `m.jh` and `t.test.jh` into a fresh dir and pass the dir to `fn`. */
async function withFiles<T>(testSrc: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-mock-literal-"));
  try {
    writeFileSync(join(dir, "m.jh"), MODULE);
    writeFileSync(join(dir, "t.test.jh"), testSrc);
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Compile diagnostics of `t.test.jh` as `line:col code message`. */
function diagnostics(testSrc: string): Promise<string[]> {
  return withFiles(testSrc, (dir) =>
    collectDiagnostics(loadModuleGraph(join(dir, "t.test.jh"), dir))
      .sorted()
      .map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`),
  );
}

/** Compile (must be clean) and run `t.test.jh`; exit code and plain stdout. */
function run(testSrc: string): Promise<{ code: number; out: string }> {
  return withFiles(testSrc, async (dir) => {
    const graph = loadModuleGraph(join(dir, "t.test.jh"), dir);
    assert.deepEqual(collectDiagnostics(graph).formatLines(), []);
    const outDir = mkdtempSync(join(tmpdir(), "jaiph-mock-literal-build-"));
    const chunks: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((s: string | Uint8Array): boolean => {
      if (typeof s !== "string") return orig(s);
      chunks.push(s);
      return true;
    }) as typeof process.stdout.write;
    try {
      const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
      const code = await runTestFile(graph, dir, scriptsDir, graph.modules.get(graph.entryFile)!.ast.tests ?? []);
      const plain = chunks.join("").replace(/\x1b\[[0-9;]*m/g, "").replace(/ \d+s\n/g, " <time>\n");
      return { code, out: plain };
    } finally {
      process.stdout.write = orig;
      rmSync(outDir, { recursive: true, force: true });
    }
  });
}

test("a mock def returns false, 3, and { ok: true, n: 2 } for typed defs; each binds its JSON value", async () => {
  const r = await run(`import "m.jh" as m

test "typed literal mocks" {
  mock def m.flag() {
    return false
  }
  mock def m.count() {
    return 3
  }
  mock def m.stat() {
    return { ok: true, n: 2 }
  }
  mock def m.scaled(x) {
    return x.n
  }
  const out = m.report()
  expect_equal out "false 3 true 2 2 {\\"ok\\":true,\\"n\\":2} {\\"ok\\":false,\\"n\\":3}"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ typed literal mocks\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});

test("a mock def return not assignable to the real def's type is E_VALIDATE with the typed-def message", async () => {
  const diags = await diagnostics(`import "m.jh" as m

test "bad mocks" {
  mock def m.flag() {
    return "x"
  }
  mock def m.count() {
    return true
  }
  mock def m.stat() {
    return { ok: "yes", n: 2 }
  }
  mock def m.scaled(x) {
    return x.missing
  }
  const out = m.report()
}
`);
  assert.deepEqual(diags, [
    '5:5 E_VALIDATE def "m.flag" returns boolean: expected boolean, got string',
    '8:5 E_VALIDATE def "m.count" returns number: expected number, got boolean',
    '11:5 E_VALIDATE def "m.stat" returns Stat: ok: expected boolean, got string',
    // The mock's `x` takes the real `s: Stat` parameter type by position.
    '14:5 E_VALIDATE ${x.missing}: field "missing" is not defined on the record type for "x"; available fields: ok, n',
    '14:5 E_VALIDATE def "m.scaled" returns number: expected number, got string',
  ]);
});

test("a mock of an untyped def returns text: a bare number return is E_VALIDATE, a string passes", async () => {
  const bad = await diagnostics(`import "m.jh" as m

test "untyped" {
  mock def m.label() {
    return 7
  }
  const out = m.label()
}
`);
  assert.deepEqual(bad, [
    '5:5 E_VALIDATE def "m.label" has no return type, so return 7 needs one: def m.label(…): number; or return "7" for text',
  ]);
  const ok = await diagnostics(`import "m.jh" as m

test "untyped" {
  mock def m.label() {
    return "7"
  }
  const out = m.label()
  expect_equal out "7"
}
`);
  assert.deepEqual(ok, []);
});

test("a real typed def's bare true / 1 return binds its JSON value", async () => {
  const r = await run(`import "m.jh" as m

test "real defs" {
  const out = m.report()
  expect_equal out "true 1 false 0 0 {\\"ok\\":false,\\"n\\":0} {\\"ok\\":true,\\"n\\":1}"
}
`);
  assert.equal(r.out, "testing t.test.jh\n  ▸ real defs\n  ✓ <time>\n✓ 1 test(s) passed\n");
  assert.equal(r.code, 0);
});
