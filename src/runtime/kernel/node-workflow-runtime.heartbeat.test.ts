import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

function makeRuntime(root: string, jh: string): NodeWorkflowRuntime {
  const graph = buildRuntimeGraph(jh);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    JAIPH_TEST_MODE: "1",
    JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
  };
  return new NodeWorkflowRuntime(graph, { env, cwd: root, suppressLiveEvents: true });
}

// `runNamedDef` must stop the heartbeat interval in `finally`, so a def whose
// execution throws (not every failure is a status-1 StepResult — an unexpected
// runtime throw escapes `executeDef`) never leaves the 10s timer running. Before
// the fix the `stopHeartbeat()` call sat after the `await` and was skipped on a
// throw, leaking the timer; this pins the `finally`.
test("runNamedDef: a throwing def leaves no heartbeat timer running", async () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-heartbeat-throw-"));
  try {
    const jh = join(root, "tools.jh");
    writeFileSync(jh, ["export def main() {", '  log "x"', "}", ""].join("\n"));
    const runtime = makeRuntime(root, jh);

    // The heartbeat timer is running right after construction.
    const internals = runtime as unknown as { heartbeatTimer: unknown; executeDef: () => Promise<never> };
    assert.notEqual(internals.heartbeatTimer, undefined, "heartbeat should be running before the def");

    // Force the def's execution to throw so `runNamedDef` unwinds through its
    // `finally` rather than its normal return.
    internals.executeDef = () => Promise.reject(new Error("boom"));

    await assert.rejects(runtime.runNamedDef("main", []), /boom/);
    assert.equal(internals.heartbeatTimer, undefined, "heartbeat timer must be cleared after a throw");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Sanity: the normal (non-throwing) path still stops the heartbeat.
test("runNamedDef: the heartbeat timer is cleared after a normal run", async () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-heartbeat-ok-"));
  try {
    const jh = join(root, "tools.jh");
    writeFileSync(jh, ["export def main() {", '  return "ok"', "}", ""].join("\n"));
    const runtime = makeRuntime(root, jh);
    const result = await runtime.runNamedDef("main", []);
    assert.equal(result.status, 0);
    const internals = runtime as unknown as { heartbeatTimer: unknown };
    assert.equal(internals.heartbeatTimer, undefined, "heartbeat timer must be cleared after a normal run");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
