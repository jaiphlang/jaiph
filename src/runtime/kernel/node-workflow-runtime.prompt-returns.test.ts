// Typed-prompt returns-check failures in a `catch` / `recover` binding
// (typed-records follow-up): when a `prompt … returns T` output fails its shape
// check, the step fails deterministically (not a transport retry) and the
// failure message is captured on the failing step's stderr. A def that wraps the
// prompt is the catchable unit, so its `catch` / `recover` binding — the failed
// step's stdout THEN stderr merged (docs/language.md "catch and recover") —
// contains the agent's raw output followed by the validation message, and a
// `recover` repair body sees the message on the first failed attempt before the
// retry succeeds. This mirrors the typed-script behaviour in
// node-workflow-runtime.script-returns.test.ts.

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { _backendSpawn } from "./prompt-backends";

/** A fake agent child for the custom-command backend: writes `payload` to stdout then closes 0. */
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

/**
 * Run `main` with the agent backend stubbed to reply with `payloads[i]` on the
 * i-th call (the last entry repeats). `mainLines` is the body of `main`; a
 * `def ask()` that captures a typed prompt is prepended so the prompt failure
 * surfaces through a catchable def call.
 */
async function run(
  mainLines: string[],
  payloads: string[],
): Promise<{ status: number; returned: string; runtime: NodeWorkflowRuntime; calls: number; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-prompt-returns-"));
  const jh = join(root, "m.jh");
  writeFileSync(
    jh,
    [
      "type R = { verdict: string }",
      "def ask() {",
      '  const r = prompt "classify" returns R',
      '  return "${r.verdict}"',
      "}",
      "export def main() {",
      ...mainLines.map((l) => `  ${l}`),
      "}",
      "",
    ].join("\n"),
  );
  const agent = join(root, "echo-agent");
  writeFileSync(agent, "#!/usr/bin/env bash\ncat\n", { mode: 0o755 });
  const { scriptsDir } = buildScripts(jh, root);
  let calls = 0;
  const orig = _backendSpawn.spawn;
  _backendSpawn.spawn = ((_command: string, _args: string[], _opts: { env: NodeJS.ProcessEnv }) => {
    const payload = payloads[Math.min(calls, payloads.length - 1)]!;
    calls += 1;
    return fakeAgentChild(payload) as unknown as ReturnType<typeof _backendSpawn.spawn>;
  }) as typeof _backendSpawn.spawn;
  try {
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
    let returned = "";
    try {
      returned = status === 0 ? readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8") : "";
    } catch { /* no return */ }
    return { status, returned, runtime, calls, root };
  } finally {
    _backendSpawn.spawn = orig;
  }
}

/** The failing step's stderr, propagated to the `ask` def's `.err` capture. */
function askErr(runtime: NodeWorkflowRuntime): string {
  const runDir = runtime.getRunDir();
  const name = readdirSync(runDir).find((f) => f.includes("def__ask") && f.endsWith(".err") && readFileSync(join(runDir, f), "utf8").length > 0);
  return name ? readFileSync(join(runDir, name), "utf8") : "";
}

test("the ask def's .err records the typed-prompt shape-mismatch message", async () => {
  const r = await run(["ask()"], ['{"verdict": 5}']);
  try {
    assert.notEqual(r.status, 0);
    assert.match(askErr(r.runtime), /prompt response field "verdict" expected string, got number/);
  } finally {
    rmSync(r.root, { recursive: true, force: true });
  }
});

test("catch binding contains the raw output and the validation message", async () => {
  const r = await run(['ask() catch (e) { return "${e}" }'], ['{"verdict": 5}']);
  try {
    assert.equal(r.status, 0, askErr(r.runtime));
    // Raw agent output stays in the binding, then the message appended after it.
    assert.match(r.returned, /"verdict": 5/);
    assert.match(r.returned, /prompt response field "verdict" expected string, got number/);
  } finally {
    rmSync(r.root, { recursive: true, force: true });
  }
});

test("catch binding reports an invalid-JSON failure too", async () => {
  const r = await run(['ask() catch (e) { return "${e}" }'], ["not json at all"]);
  try {
    assert.equal(r.status, 0, askErr(r.runtime));
    assert.match(r.returned, /not json at all/);
    assert.match(r.returned, /prompt returned invalid JSON/);
  } finally {
    rmSync(r.root, { recursive: true, force: true });
  }
});

// Security follow-up: `extractJson` no longer writes the parse-failure diagnostic
// (which echoes untrusted model text) to the runner's stderr, where a crafted
// `__JAIPH_EVENT__` line could forge a host event. It returns the diagnostic and
// the runtime attaches it to the failing step's error. The diagnostic — including
// the answer's last line — must stay visible to the user in the step's `.err`.
test("the parse-failure diagnostic, including the answer's last line, reaches the step error", async () => {
  const r = await run(["ask()"], ["prose with no json\nstill not json"]);
  try {
    assert.notEqual(r.status, 0);
    const err = askErr(r.runtime);
    assert.match(err, /prompt returned invalid JSON \(parse error\)/);
    assert.match(err, /Last line: still not json/);
  } finally {
    rmSync(r.root, { recursive: true, force: true });
  }
});

test("recover repair body sees the message on the first failed attempt, then the retry succeeds", async () => {
  // First reply fails the shape check; the repair body streams the failure
  // handle (raw output + message) to a sentinel file, then the second reply is
  // valid and the retried `ask()` passes.
  const r = await run(
    [
      "ask() recover (e) {",
      `  stdin e -> 'cat > "$JAIPH_WORKSPACE/seen.txt"'()`,
      "}",
      'log "recovered"',
    ],
    ['{"verdict": 5}', '{"verdict": "approve"}'],
  );
  try {
    assert.equal(r.status, 0, askErr(r.runtime));
    assert.equal(r.calls, 2, "the backend must be called twice (fail, then succeed)");
    const seen = readFileSync(join(r.root, "seen.txt"), "utf8");
    assert.match(seen, /"verdict": 5/, "the repair body sees the raw first output");
    assert.match(seen, /prompt response field "verdict" expected string, got number/, "and the validation message");
  } finally {
    rmSync(r.root, { recursive: true, force: true });
  }
});
