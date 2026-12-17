// Runtime behaviour of the postfix `fold`: string accumulation, a record
// accumulator, an empty source (gives INIT), `return acc` keeping the value,
// sequential order, a failing round failing the fold (later rounds skipped),
// `catch` inside the body, a nested fold, per-round `[i]` run-tree nodes whose
// child steps keep their real names (and the pinned `run_summary` shape), and a
// mocked prompt in the body.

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

/**
 * Run a program and capture the live `__JAIPH_EVENT__` step stream (the same
 * events `run_summary.jsonl` records). In-process runs do not write the durable
 * journal — it keys off the global `process.env` — so the live stream is how a
 * unit test inspects the step tree (names, `index`, parent nesting).
 */
async function runProgramWithEvents(
  root: string,
  src: string,
): Promise<{ status: number; returned: string; runDir: string; events: StepRec[] }> {
  const jh = join(root, "m.jh");
  writeFileSync(jh, src);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: false,
  });
  const lines: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown as (c: string | Uint8Array) => boolean) = (chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    for (const line of text.split(/\n/)) {
      const i = line.indexOf("__JAIPH_EVENT__ ");
      if (i !== -1) lines.push(line.slice(i + "__JAIPH_EVENT__ ".length));
    }
    return true;
  };
  let status: number;
  try {
    status = await runtime.runMain([]);
  } finally {
    (process.stderr.write as unknown as typeof process.stderr.write) = original as typeof process.stderr.write;
  }
  const runDir = runtime.getRunDir();
  const returnFile = join(runDir, "return_value.txt");
  const returned = status === 0 && existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
  const events = lines
    .map((l) => JSON.parse(l) as StepRec)
    .filter((o) => o.type === "STEP_START" || o.type === "STEP_END");
  return { status, returned, runDir, events };
}

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-fold-rt-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

type StepRec = { type: string; kind: string; name: string; func: string; index?: number; status: number | null; id: string; parent_id: string | null };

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
      '  const state = xs fold (acc: Acc = { items: [], last: "none" }, x) {',
      '    return { items: [x.n], last: x.n }',
      "  }",
      '  return "${state.last}"',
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
    const { status, runDir, events } = await runProgramWithEvents(root, [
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
    // Round 0 ran mark(a); round 1 failed at boom; round 2's mark never ran. The steps
    // keep their real names (not `[i]`): exactly one mark and one boom ran.
    const names = childStepNames(runDir);
    assert.deepEqual(names, ["def__main", "script__boom", "script__mark"]);
    // The failing leaf is named `script boom`, nested under the `[1]` round node.
    const ev = events;
    const boom = ev.find((e) => e.type === "STEP_END" && e.kind === "script" && e.name === "boom");
    assert.ok(boom && boom.status === 1, "boom failed and keeps its name");
    const round1 = ev.find((e) => e.type === "STEP_START" && e.kind === "fold" && e.index === 1);
    assert.ok(round1, "round [1] is its own node");
    assert.equal(boom!.parent_id, round1!.id, "the failing boom is a child of round [1]");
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

test("each round is its own [i] node; its steps are children keeping their real names", async () => {
  await withTempDir(async (root) => {
    const { status, runDir, events } = await runProgramWithEvents(root, [
      "script up = 'printf %s \"$1\" | tr a-z A-Z'",
      "def add(a, b) {",
      '  return "${a}${b}"',
      "}",
      "export def main() {",
      '  const xs = [{ n: "a" }, { n: "b" }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      "    const u = up(x.n)",
      "    const s = add(acc, u)",
      "    return s",
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    // Real names survive: both body steps (`up`, `add`) appear per round, not `[i]`.
    assert.deepEqual(childStepNames(runDir), ["def__add", "def__add", "def__main", "script__up", "script__up"]);

    const ev = events;
    // Two round nodes, `[0]` and `[1]`, each a child of `def main`.
    const main = ev.find((e) => e.type === "STEP_START" && e.kind === "def" && e.name === "main")!;
    const rounds = ev.filter((e) => e.type === "STEP_START" && e.kind === "fold");
    assert.deepEqual(rounds.map((r) => r.name), ["[0]", "[1]"]);
    assert.deepEqual(rounds.map((r) => r.index), [0, 1]);
    for (const r of rounds) assert.equal(r.parent_id, main.id, "round node's parent is def main");
    // Each round's two steps nest under that round, keeping `up` / `add`.
    for (const r of rounds) {
      const children = ev.filter((e) => e.type === "STEP_START" && e.parent_id === r.id);
      assert.deepEqual(children.map((c) => `${c.kind} ${c.name}`), ["script up", "def add"]);
    }
  });
});

test("run_summary.jsonl shape: STEP_START/STEP_END carry real func/name plus the [i] parent", async () => {
  await withTempDir(async (root) => {
    const { status, events } = await runProgramWithEvents(root, [
      "script up = 'printf %s \"$1\" | tr a-z A-Z'",
      "export def main() {",
      '  const xs = [{ n: "a" }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      "    const u = up(x.n)",
      "    return u",
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    const ev = events.map((e) => ({ type: e.type, kind: e.kind, name: e.name, func: e.func, index: e.index, status: e.status }));
    const main = ev.find((e) => e.kind === "def" && e.name === "main")!;
    // The round node: kind `fold`, name `[0]`, carries `index`.
    assert.deepEqual(
      ev.filter((e) => e.kind === "fold"),
      [
        { type: "STEP_START", kind: "fold", name: "[0]", func: "fold", index: 0, status: null },
        { type: "STEP_END", kind: "fold", name: "[0]", func: "fold", index: 0, status: 0 },
      ],
    );
    // The inner step keeps its real func/name (`up`) and carries no index itself.
    assert.deepEqual(
      ev.filter((e) => e.kind === "script"),
      [
        { type: "STEP_START", kind: "script", name: "up", func: "up", index: undefined, status: null },
        { type: "STEP_END", kind: "script", name: "up", func: "up", index: undefined, status: 0 },
      ],
    );
    assert.ok(main, "main step is present");
  });
});

test("a nested fold keeps both the outer and inner round nodes with their steps", async () => {
  await withTempDir(async (root) => {
    const { status, returned, events } = await runProgramWithEvents(root, [
      "script up = 'printf %s \"$1\" | tr a-z A-Z'",
      "export def main() {",
      '  const xs = [{ ys: ["a", "b"] }, { ys: ["c"] }]',
      "  const out = xs fold (acc: string = \"\", x) {",
      "    const inner = x.ys fold (acc2: string = acc, y) {",
      "      const u = up(y)",
      '      return "${acc2}${u}"',
      "    }",
      "    return inner",
      "  }",
      "  return out",
      "}",
      "",
    ].join("\n"));
    assert.equal(status, 0);
    assert.equal(returned, "ABC");
    const ev = events;
    // Outer rounds [0],[1]; each has inner fold rounds nested under it, and `up` runs
    // as a leaf keeping its name inside each inner round.
    const outer = ev.filter((e) => e.type === "STEP_START" && e.kind === "fold" && e.parent_id?.length && ev.some((m) => m.id === e.parent_id && m.kind === "def"));
    assert.equal(outer.length, 2, "two outer rounds");
    const inner = ev.filter((e) => e.type === "STEP_START" && e.kind === "fold" && outer.some((o) => o.id === e.parent_id));
    assert.equal(inner.length, 3, "three inner rounds (2 + 1)");
    for (const i of inner) {
      const ups = ev.filter((e) => e.type === "STEP_START" && e.kind === "script" && e.name === "up" && e.parent_id === i.id);
      assert.equal(ups.length, 1, "each inner round runs up once, keeping its name");
    }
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
      // Each round the echo prompt returns <acc>|<element>, so the accumulator grows.
      const rf = join(runtime.getRunDir(), "return_value.txt");
      assert.equal(readFileSync(rf, "utf8"), "start|a|b|c");
    } finally {
      _backendSpawn.spawn = orig;
    }
  });
});
