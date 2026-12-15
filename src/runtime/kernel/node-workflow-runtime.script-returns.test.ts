import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of a typed script (`script … returns T`, typed-records 4/11):
// the trimmed stdout must be exactly one JSON value matching T (no extraction);
// a mismatch fails the step like any failure (so `catch` / `recover` handle it);
// a valid value binds as a record so `${c.field}` reads the parsed value.

const TYPE = 'type Config = { name: string, port: number, meta: { tag: string } }';

/** The failing step's error, propagated to the `main` def's `.err` capture. */
function mainErr(runtime: NodeWorkflowRuntime): string {
  const runDir = runtime.getRunDir();
  const name = readdirSync(runDir).find((f) => f.includes("def__main") && f.endsWith(".err"));
  return name ? readFileSync(join(runDir, name), "utf8") : "";
}

/** Build a program whose `load` script runs `scriptBody` and run `main`. */
async function run(
  root: string,
  scriptBody: string,
  mainLines: string[],
  extraDecls: string[] = [],
): Promise<{ status: number; err: string; returned: string; runtime: NodeWorkflowRuntime }> {
  const jh = join(root, "m.jh");
  writeFileSync(
    jh,
    [
      TYPE,
      ...extraDecls,
      "script load = '''",
      ...scriptBody.split("\n").map((l) => `  ${l}`),
      "'''",
      "returns Config",
      "export def main() {",
      ...mainLines.map((l) => `  ${l}`),
      "}",
      "",
    ].join("\n"),
  );
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: {
      ...process.env,
      JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
      JAIPH_SCRIPTS: scriptsDir,
      JAIPH_WORKSPACE: root,
    },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const runDir = runtime.getRunDir();
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runDir, "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  return { status, err: mainErr(runtime), returned, runtime };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-script-returns-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

test("valid JSON binds a record; extra keys are dropped and reads are canonical", async () => {
  await withTempDir(async (root) => {
    const r = await run(
      root,
      `printf '%s' '{ "port": 8080, "name": "api", "extra": true, "meta": { "tag": "prod", "junk": 1 } }'`,
      ["const c = load()", "return c"],
    );
    assert.equal(r.status, 0);
    // Canonical: keys in declared order, unknown keys dropped.
    assert.equal(r.returned, '{"name":"api","port":8080,"meta":{"tag":"prod"}}');
  });
});

test("a nested field reads its scalar text", async () => {
  await withTempDir(async (root) => {
    const r = await run(
      root,
      `printf '%s' '{"name":"api","port":8080,"meta":{"tag":"prod"}}'`,
      ["const c = load()", 'return "${c.meta.tag}"'],
    );
    assert.equal(r.status, 0);
    assert.equal(r.returned, "prod");
  });
});

test("trailing prose after the JSON fails (no extraction, unlike a prompt)", async () => {
  await withTempDir(async (root) => {
    const r = await run(
      root,
      `printf '%s\\n%s' '{"name":"api","port":8080,"meta":{"tag":"prod"}}' 'all done'`,
      ["const c = load()", "return c"],
    );
    assert.notEqual(r.status, 0);
    assert.match(r.err, /script "load" returns Config: not valid JSON/);
  });
});

test("invalid JSON fails with the not-valid-JSON message", async () => {
  await withTempDir(async (root) => {
    const r = await run(root, `printf '%s' 'not json at all'`, ["const c = load()", "return c"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /script "load" returns Config: not valid JSON: /);
  });
});

test("a nested shape mismatch fails with the nested JSON path", async () => {
  await withTempDir(async (root) => {
    const r = await run(
      root,
      `printf '%s' '{"name":"api","port":"nope","meta":{"tag":"prod"}}'`,
      ["const c = load()", "return c"],
    );
    assert.notEqual(r.status, 0);
    assert.match(r.err, /script "load" returns Config: port expected number, got string/);
  });
});

test("a non-zero exit fails without any parse message", async () => {
  await withTempDir(async (root) => {
    const r = await run(root, `echo "boom" >&2\nexit 3`, ["const c = load()", "return c"]);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.err, /not valid JSON|returns Config:/);
    assert.match(r.err, /boom/);
  });
});

test("catch binding contains the raw output and the parse-failure message", async () => {
  await withTempDir(async (root) => {
    const r = await run(
      root,
      `printf '%s' 'nope'`,
      ['load() catch (e) { return "${e}" }'],
    );
    assert.equal(r.status, 0);
    // The merged stdout-then-stderr binding keeps the raw output, then the
    // validation message appended to the stderr part after it.
    assert.match(r.returned, /nope/);
    assert.match(r.returned, /script "load" returns Config: not valid JSON/);
  });
});

test("recover retries and succeeds on the second attempt", async () => {
  await withTempDir(async (root) => {
    // First attempt prints bad JSON (fails the returns check); the recover body
    // creates a flag file so the retried run prints a valid Config and passes.
    const scriptBody = [
      'if [ -f "$JAIPH_WORKSPACE/ok" ]; then',
      `  printf '%s' '{"name":"api","port":1,"meta":{"tag":"t"}}'`,
      "else",
      `  printf '%s' 'bad'`,
      "fi",
    ].join("\n");
    const r = await run(root, scriptBody, [
      `load() recover (e) { 'touch "$JAIPH_WORKSPACE/ok"'() }`,
      'log "recovered"',
    ]);
    // Status 0 only if the recover body ran and the retry's valid JSON passed
    // the returns check; a single attempt would fail on the bad first output.
    assert.equal(r.status, 0, r.err);
  });
});

test("recover repair body sees the raw output and message on the first failed attempt", async () => {
  await withTempDir(async (root) => {
    // The first attempt prints bad JSON (fails the returns check). The repair
    // body streams the failure handle (raw output THEN the validation message)
    // to a sentinel file and touches the flag so the retried run passes.
    const scriptBody = [
      'if [ -f "$JAIPH_WORKSPACE/ok" ]; then',
      `  printf '%s' '{"name":"api","port":1,"meta":{"tag":"t"}}'`,
      "else",
      `  printf '%s' 'bad-output'`,
      "fi",
    ].join("\n");
    const r = await run(root, scriptBody, [
      "load() recover (e) {",
      `  stdin e -> 'cat > "$JAIPH_WORKSPACE/seen.txt"'()`,
      `  'touch "$JAIPH_WORKSPACE/ok"'()`,
      "}",
      'log "recovered"',
    ]);
    assert.equal(r.status, 0, r.err);
    const seen = readFileSync(join(root, "seen.txt"), "utf8");
    assert.match(seen, /bad-output/, "the repair body sees the raw first output");
    assert.match(seen, /script "load" returns Config: not valid JSON/, "and the validation message");
  });
});

test("async load() resolves to the record", async () => {
  await withTempDir(async (root) => {
    const r = await run(
      root,
      `printf '%s' '{"name":"api","port":8080,"meta":{"tag":"prod"}}'`,
      ["const h = async load()", 'return "${h.meta.tag}"'],
    );
    assert.equal(r.status, 0);
    assert.equal(r.returned, "prod");
  });
});

/** Build + run a program with a custom `returns T` type and script body. */
async function runTyped(
  root: string,
  typeDecl: string,
  scriptBody: string,
  mainLines: string[],
  scriptDecl: string[] = ["script load = '''", ...scriptBody.split("\n").map((l) => `  ${l}`), "'''", "returns T"],
): Promise<{ status: number; err: string; returned: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(
    jh,
    [
      typeDecl,
      ...scriptDecl,
      "export def main() {",
      ...mainLines.map((l) => `  ${l}`),
      "}",
      "",
    ].join("\n"),
  );
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const runDir = runtime.getRunDir();
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runDir, "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  return { status, err: mainErr(runtime), returned };
}

test("an absent optional field read through ?? yields the default and is omitted from canonical output", async () => {
  await withTempDir(async (root) => {
    // `summary` is optional (`string?`), so a bare read is a compile error; read it
    // with `?? ""` (optional values). The absent field is still dropped from `${c}`.
    const r = await runTyped(
      root,
      "type T = { name: string, summary: string? }",
      `printf '%s' '{"name":"api"}'`,
      ["const c = load()", 'log "[${c.summary ?? ""}]"', "return c"],
    );
    assert.equal(r.status, 0, r.err);
    assert.equal(r.returned, '{"name":"api"}');
  });
});

test("a NUL byte in a typed script value fails at the script step with the NUL message", async () => {
  await withTempDir(async (root) => {
    // The script prints the JSON escape `\u0000`, which parses to a real NUL in
    // the string value. It must fail here (at `load`) with the NUL message, not
    // later when `r.a` is handed to a subprocess as a null-byte-bearing argument.
    const r = await runTyped(
      root,
      "type T = { a: string }",
      String.raw`printf '%s' '{"a":"x\u0000y"}'`,
      ["const c = load()", "return c"],
    );
    assert.notEqual(r.status, 0);
    assert.match(r.err, /script "load" returns T: a contains a NUL character/);
  });
});

test("one-line script with returns on the next line binds a record", async () => {
  await withTempDir(async (root) => {
    const r = await runTyped(root, "type T = { tag: string }", "", ['const c = load()', 'return "${c.tag}"'], [
      String.raw`script load = 'printf "%s" "{\"tag\":\"x\"}"'`,
      "returns T",
    ]);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.returned, "x");
  });
});

test("one-line script with returns on the next line fails on non-JSON like the block form", async () => {
  await withTempDir(async (root) => {
    const main = ["const c = load()", "return c"];
    const block = await runTyped(root, "type T = { tag: string }", "printf '%s' 'not json'", main);
    const oneline = await runTyped(root, "type T = { tag: string }", "", main, [
      "script load = 'printf \"%s\" \"not json\"'",
      "returns T",
    ]);
    assert.notEqual(oneline.status, 0);
    assert.match(oneline.err, /script "load" returns T: not valid JSON: /);
    assert.equal(oneline.err, block.err);
  });
});
