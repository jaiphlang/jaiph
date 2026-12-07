import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of record / array literals (typed-records 5/11): the value is
// built field by field in source order and stored canonical; a producing field is
// a force site; a failing field stops later fields and carries its path.

/** A fake agent that writes `payload` to stdout and exits 0. */
function writeFakeAgent(agentPath: string, payload: string): void {
  writeFileSync(
    agentPath,
    ["#!/usr/bin/env bash", "set -u", "cat >/dev/null 2>&1 || true", `printf '%s' '${payload}'`, ""].join("\n"),
    { mode: 0o755 },
  );
}

async function runProgram(
  root: string,
  src: string,
  payload = "{}",
): Promise<{ status: number; returned: string; runDir: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const agent = join(root, "fake-agent");
  writeFakeAgent(agent, payload);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: {
      ...process.env,
      JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
      JAIPH_SCRIPTS: scriptsDir,
      JAIPH_AGENT_BACKEND: "cursor",
      JAIPH_AGENT_COMMAND: agent,
      JAIPH_WORKSPACE: root,
    },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const runDir = runtime.getRunDir();
  const returnFile = join(runDir, "return_value.txt");
  const returned = status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
  return { status, returned, runDir };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-reclit-rt-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

test("a data literal stores canonical bytes: declared order, numbers and booleans as JSON", async () => {
  await withTempDir(async (root) => {
    const src = [
      "export def main() {",
      '  const r = { b: 2, a: "x", flag: true, nested: { y: 1 }, list: [1, 2] }',
      '  return "${r}"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, '{"b":2,"a":"x","flag":true,"nested":{"y":1},"list":[1,2]}');
  });
});

test("the responses example: a prompt field and a def field are both bound; a nested field reads", async () => {
  await withTempDir(async (root) => {
    const src = [
      "def ci_report() {",
      '  return "done"',
      "}",
      "export def main() {",
      "  const responses = {",
      '    agent2: prompt "hello" returns "{ hello: string }",',
      "    report: ci_report()",
      "  }",
      '  return "${responses.agent2.hello} / ${responses.report}"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src, '{"hello":"world"}');
    assert.equal(status, 0);
    assert.equal(returned, "world / done");
  });
});

test("an output handle is forced in a field (the field holds the full text, not a handle)", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script big = 'printf \"%s\" \"hello-handle\"'",
      "export def main() {",
      "  const r = { out: big() }",
      '  return "${r.out}"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, "hello-handle");
  });
});

test("a failing field stops later fields and carries the field path", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script boom = 'echo boom-failed >&2; exit 3'",
      "script mark = 'touch ran_b.txt'",
      "export def main() {",
      "  const r = { a: boom(), b: mark() }",
      '  return "${r}"',
      "}",
      "",
    ].join("\n");
    const { status, runDir } = await runProgram(root, src);
    assert.notEqual(status, 0, "the step fails");
    assert.ok(!existsSync(join(root, "ran_b.txt")), "the later field's script did not run");
    // The failure names the field path `r.a`, prefixed to the script's error.
    const errFile = readdirSync(runDir).find((f) => f.endsWith("def__main.err"));
    assert.ok(errFile, "the main def wrote an error artifact");
    const errText = readFileSync(join(runDir, errFile!), "utf8");
    assert.match(errText, /r\.a:/, "the error carries the failing field's path");
  });
});

// --- `async` record-literal fields (typed-records follow-up) -----------------

/** The child steps' display names from their `NNNNNN-<kind>__<name>.out` capture files. */
function childStepNames(runDir: string): string[] {
  return readdirSync(runDir)
    .filter((f) => /^\d{6}-.*\.out$/.test(f))
    .map((f) => f.replace(/^\d{6}-/, "").replace(/\.out$/, ""))
    .sort();
}

test("two async fields run concurrently: wall time is well under the sum", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script slow_a = 'sleep 0.4; printf a'",
      "script slow_b = 'sleep 0.4; printf b'",
      "export def main() {",
      "  const r = { a: async slow_a(), b: async slow_b() }",
      '  return "${r.a}${r.b}"',
      "}",
      "",
    ].join("\n");
    const started = Date.now();
    const { status, returned } = await runProgram(root, src);
    const elapsed = Date.now() - started;
    assert.equal(status, 0);
    assert.equal(returned, "ab");
    // Sequential would be ~0.8s; concurrent joins near ~0.4s. Generous upper bound.
    assert.ok(elapsed < 700, `expected concurrent fan-out, took ${elapsed}ms`);
  });
});

test("a failing async field fails the literal with its error", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script boom = 'echo boom-failed >&2; exit 3'",
      "script ok = 'printf ok'",
      "export def main() {",
      "  const r = { a: async ok(), b: async boom() }",
      '  return "${r}"',
      "}",
      "",
    ].join("\n");
    const { status, runDir } = await runProgram(root, src);
    assert.notEqual(status, 0, "the step fails");
    const errFile = readdirSync(runDir).find((f) => f.endsWith("def__main.err"));
    const errText = readFileSync(join(runDir, errFile!), "utf8");
    assert.match(errText, /r\.b:/, "the error carries the failing field's path");
  });
});

test("with two failures the earlier field in source order wins even when the later fails first", async () => {
  await withTempDir(async (root) => {
    // `a` sleeps then fails (finishes LAST); `b` fails immediately (finishes FIRST).
    const src = [
      "script slow_fail = 'sleep 0.3; echo from-a >&2; exit 1'",
      "script fast_fail = 'echo from-b >&2; exit 2'",
      "export def main() {",
      "  const r = { a: async slow_fail(), b: async fast_fail() }",
      '  return "${r}"',
      "}",
      "",
    ].join("\n");
    const { status, runDir } = await runProgram(root, src);
    assert.notEqual(status, 0);
    const errFile = readdirSync(runDir).find((f) => f.endsWith("def__main.err"));
    const errText = readFileSync(join(runDir, errFile!), "utf8");
    // The first field in SOURCE order (`a`) wins, not the first to finish (`b`).
    assert.match(errText, /r\.a:/, "the earlier field in source order wins");
    assert.doesNotMatch(errText, /r\.b:/, "the later field is not the reported failure");
  });
});

test("a mix of async and plain fields builds in order", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script a_s = 'printf A'",
      "export def main() {",
      '  const r = { x: "plain", y: async a_s(), z: 5 }',
      '  return "${r.x}-${r.y}-${r.z}"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, "plain-A-5");
  });
});

test("an async field nested in a nested literal joins and builds", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script owner_s = 'printf alice'",
      "export def main() {",
      "  const r = { meta: { owner: async owner_s() } }",
      '  return "${r.meta.owner}"',
      "}",
      "",
    ].join("\n");
    const { status, returned } = await runProgram(root, src);
    assert.equal(status, 0);
    assert.equal(returned, "alice");
  });
});

test("the run tree shows one child per async field, labelled with its field path", async () => {
  await withTempDir(async (root) => {
    const src = [
      "script a_s = 'printf A'",
      "script b_s = 'printf B'",
      "export def main() {",
      "  const r = { a: async a_s(), b: async b_s() }",
      '  return "${r.a}${r.b}"',
      "}",
      "",
    ].join("\n");
    const { status, runDir } = await runProgram(root, src);
    assert.equal(status, 0);
    // One child step per async field, each labelled with its field path (and the
    // enclosing `def__main`). No extra or missing child steps.
    assert.deepEqual(childStepNames(runDir), ["def__main", "script__r.a", "script__r.b"]);
  });
});
