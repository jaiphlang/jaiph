// Runtime behaviour of the postfix `fold`: string accumulation, a record
// accumulator, an empty source (gives INIT), `return acc` keeping the value,
// sequential order, a failing round failing the fold (later rounds skipped),
// `catch` inside the body, a nested fold, run-tree `[i]` labels, and a mocked
// prompt in the body.

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { _backendSpawn } from "./prompt-backends";

async function runProgram(root: string, src: string): Promise<{ status: number; returned: string; runDir: string }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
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
  const root = mkdtempSync(join(tmpdir(), "jaiph-fold-rt-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

function childStepNames(runDir: string): string[] {
  return readdirSync(runDir)
    .filter((f) => /^\d{6}-.*\.out$/.test(f))
    .map((f) => f.replace(/^\d{6}-/, "").replace(/\.out$/, ""))
    .sort();
}

test("string accumulation over three elements", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]',
      '  const summary = xs fold (acc: string = "", x) {',
      '    return "${acc}${x.n}"',
      "  }",
      "  return summary",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "abc");
  });
});

test("a record accumulator carries structured state", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "type Acc = { items: [string], last: string }",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]',
      '  const acc = xs fold (acc: Acc = { items: [], last: "none" }, x) {',
      '    return { items: [x.n], last: x.n }',
      "  }",
      '  return "${acc.last}"',
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "c");
  });
});

test("an empty source gives INIT", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "export def main() {",
      "  const xs: [string] = []",
      '  const summary = xs fold (acc: string = "seed", x) { return "${acc}${x}" }',
      "  return summary",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "seed");
  });
});

test("return acc keeps the value unchanged across rounds", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      '  const kept = xs fold (acc: string = "init", x) { return acc }',
      "  return kept",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "init");
  });
});

test("rounds run strictly sequentially (append order)", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "script mark = 'printf %s \"$1$2\"'",
      "export def main() {",
      '  const xs = [{ n: "1" }, { n: "2" }, { n: "3" }]',
      "  const chain = xs fold (acc: string = \"\", x) {",
      "    const s = mark(acc, x.n)",
      "    return s",
      "  }",
      "  return chain",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "123");
  });
});

test("a failing round fails the fold and later rounds do not run", async () => {
  await withTempDir(async (root) => {
    const { status, runDir } = await runProgram(root, [
      "script mark = 'printf %s \"$1\"'",
      "script boom = 'echo bad >&2; exit 1'",
      "export def main() {",
      '  const xs = [{ n: "a", f: "ok" }, { n: "b", f: "bad" }, { n: "c", f: "ok" }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      '    if x.f == "bad" {',
      "      boom(x.n)",
      "    }",
      "    const s = mark(x.n)",
      "    return s",
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.notEqual(status, 0);
    // Round 0 ran mark(a); round 1 failed at boom; round 2's mark never ran.
    const names = childStepNames(runDir);
    assert.ok(names.includes("script___0_"), `expected [0] mark, got ${names.join(",")}`);
    assert.ok(names.includes("script___1_"), `expected [1] boom, got ${names.join(",")}`);
    assert.ok(!names.includes("script___2_"), `[2] must not run, got ${names.join(",")}`);
  });
});

test("catch inside the body recovers and the fold continues", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "script boom = 'echo bad >&2; exit 1'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      "    boom(x.n) catch (e) { log e }",
      '    return "${acc}${x.n}"',
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "ab");
  });
});

test("a nested fold combines the inner and outer accumulators", async () => {
  await withTempDir(async (root) => {
    const { status, returned } = await runProgram(root, [
      "export def main() {",
      '  const xs = [{ ys: ["a", "b"] }, { ys: ["c"] }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      "    const inner = x.ys fold (acc2: string = acc, y) { return \"${acc2}${y}\" }",
      "    return inner",
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "abc");
  });
});

test("run-tree labels each round's step [i]", async () => {
  await withTempDir(async (root) => {
    const { status, runDir } = await runProgram(root, [
      "script mark = 'printf %s \"$1\"'",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      "    const s = mark(x.n)",
      "    return s",
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    // `[0]` / `[1]` labels; brackets are sanitised to `_` in the on-disk step filename.
    assert.deepEqual(childStepNames(runDir), ["def__main", "script___0_", "script___1_"]);
  });
});

/** A fake agent child that echoes the prompt text piped on stdin back on stdout. */
function fakeEchoChild(): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { destroy: () => void };
    stderr: EventEmitter & { pipe: () => void; destroy: () => void };
    stdin: { write: (c: unknown) => void; end: () => void; destroy: () => void };
    pid: number;
    kill: () => void;
  };
  const stdout = new EventEmitter() as EventEmitter & { destroy: () => void };
  stdout.destroy = () => {};
  const stderr = new EventEmitter() as EventEmitter & { pipe: () => void; destroy: () => void };
  stderr.pipe = () => {};
  stderr.destroy = () => {};
  let piped = "";
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = {
    write: (c: unknown) => { piped += String(c); },
    end: () => {
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from(piped));
        child.emit("close", 0);
      });
    },
    destroy: () => {},
  };
  child.pid = 4343;
  child.kill = () => {};
  return child;
}

test("a mocked prompt in the body builds a rolling summary", async () => {
  await withTempDir(async (root) => {
    const orig = _backendSpawn.spawn;
    _backendSpawn.spawn = (() => fakeEchoChild() as unknown as ReturnType<typeof _backendSpawn.spawn>) as typeof _backendSpawn.spawn;
    try {
      const jh = join(root, "m.jh");
      writeFileSync(jh, [
        "export def main() {",
        '  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]',
        '  const summary = xs fold (acc: string = "start", x) {',
        '    const s = prompt "${acc}|${x.n}"',
        "    return s",
        "  }",
        "  return summary",
        "}",
        "",
      ].join("\n"));
      const agent = join(root, "echo-agent");
      writeFileSync(agent, "#!/usr/bin/env bash\ncat\n", { mode: 0o755 });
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
      assert.equal(status, 0);
      // Each round the echo prompt returns "<acc>|<element>", so the accumulator grows.
      const rf = join(runtime.getRunDir(), "return_value.txt");
      assert.equal(readFileSync(rf, "utf8"), "start|a|b|c");
    } finally {
      _backendSpawn.spawn = orig;
    }
  });
});
