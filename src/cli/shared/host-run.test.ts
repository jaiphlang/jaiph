import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { ChildProcess } from "node:child_process";
import { CHAIN_KEY_FILE_ENV, ENV_GRANT_FILE_ENV } from "../../runtime";
import { launchHostRun, type HostRunOptions } from "./host-run";
import { composeResult } from "./workflow-call-exec";

// A bare EventEmitter is enough: `launchHostRun` only wires `error`/`exit`/`close`
// and (with JAIPH_RUN_TIMEOUT unset) arms no timer. No real process is spawned.
function fakeChild(): ChildProcess {
  return new EventEmitter() as ChildProcess;
}

function baseOpts(outDir: string, overrides: Partial<HostRunOptions>): HostRunOptions {
  return {
    inputAbs: join(outDir, "flow.jh"),
    workspaceRoot: outDir,
    outDir,
    scriptsDir: outDir,
    def: "main",
    args: [],
    extraEnv: {},
    effectiveConfig: {},
    stdio: "pipe",
    runId: "run-test",
    ...overrides,
  };
}

// The host-run temp dirs for one run, created under the OS tmpdir.
function jaiphTempDirs(): Set<string> {
  const out = new Set<string>();
  for (const name of readdirSync(tmpdir())) {
    if (name.startsWith("jaiph-chain-") || name.startsWith("jaiph-grant-")) out.add(name);
  }
  return out;
}

test("launchHostRun: a leader `error` settles the run as failed with the message; host survives", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "jaiph-hostrun-err-"));
  try {
    const child = fakeChild();
    const hostRun = launchHostRun(
      baseOpts(outDir, { spawnProcess: () => child, extraEnv: { X: "y" } }),
    );
    const chainDir = dirname(hostRun.runtimeEnv[CHAIN_KEY_FILE_ENV] as string);
    const grantDir = dirname(hostRun.runtimeEnv[ENV_GRANT_FILE_ENV] as string);
    assert.ok(existsSync(chainDir) && existsSync(grantDir), "handoff dirs exist before the error");

    // Spawn succeeded synchronously, then failed asynchronously (observed: spawn
    // EMFILE near the descriptor limit). With no `error` listener this emit would
    // throw an uncaught exception and crash the process.
    child.emit("error", new Error("spawn EMFILE"));
    const result = await hostRun.done;

    assert.equal(result.status, 1, "settled as a failed run");
    assert.match(result.errorText ?? "", /spawn EMFILE/, "carries the spawn error message");
    // The serve/mcp result text (composed from the settled run) names the cause.
    const composed = composeResult(
      "main",
      { logs: [], rawStderr: "", rawStdout: "" },
      result,
      result.runDir,
      {},
    );
    assert.equal(composed.isError, true);
    assert.match(composed.text, /spawn EMFILE/, "failure narrative carries the spawn error");
    // The off-process handoff dirs are removed on settle, not only on a clean exit.
    assert.ok(!existsSync(chainDir), "chain-key dir removed on error settle");
    assert.ok(!existsSync(grantDir), "grant dir removed on error settle");

    // A late `error` after the run settled is absorbed and logged, never thrown.
    child.emit("error", new Error("late EPIPE"));

    // The host still serves a following request: a second run exits cleanly.
    const child2 = fakeChild();
    const hostRun2 = launchHostRun(baseOpts(outDir, { spawnProcess: () => child2, runId: "run-test-2" }));
    child2.emit("exit", 0, null);
    child2.emit("close", 0, null);
    const r2 = await hostRun2.done;
    assert.equal(r2.status, 0, "a following run still completes");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("launchHostRun: a synchronous spawn throw leaves no grant / chain-key temp dir behind", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "jaiph-hostrun-throw-"));
  // A private TMPDIR: test files run in parallel processes, and another file's
  // run can create jaiph-chain-* / jaiph-grant-* in the shared temp dir mid-check.
  const savedTmp = process.env.TMPDIR;
  process.env.TMPDIR = mkdtempSync(join(tmpdir(), "jaiph-hostrun-tmp-"));
  const privateTmp = process.env.TMPDIR;
  try {
    const before = jaiphTempDirs();
    const throwingSpawn = (): ChildProcess => {
      throw new Error("spawn E2BIG");
    };
    assert.throws(
      () =>
        launchHostRun(
          baseOpts(outDir, { spawnProcess: throwingSpawn, extraEnv: { X: "y" } }),
        ),
      /spawn E2BIG/,
      "the synchronous throw is rethrown to the caller",
    );
    const after = jaiphTempDirs();
    const leaked = [...after].filter((n) => !before.has(n));
    assert.deepEqual(leaked, [], "the throwing spawn left no grant / chain-key temp dir behind");
  } finally {
    if (savedTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmp;
    rmSync(privateTmp, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});
