import { dirname, join } from "node:path";
import { rmSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import type { JaiphConfig } from "../../config";
import { generateChainKey, writeChainKey, CHAIN_KEY_FILE_ENV } from "../../runtime";
import { resolveRuntimeEnv, applyChainKeyFile, applyEnvGrant } from "./env";
import {
  spawnRunProcess,
  cancelRunProcess,
  waitForRunExit,
  armRunTimeout,
  parseRunTimeoutSeconds,
  setupRunSignalHandlers,
} from "./lifecycle";
import { readMetaFields } from "./run-meta";

/**
 * Everything the single host launcher needs to prepare and spawn one workflow
 * leader. The caller has already built the scripts dir (and, for the graph
 * paths, the serialized module graph) for this run.
 */
export interface HostRunOptions {
  /** Absolute path to the entry `.jh` file. */
  inputAbs: string;
  /** Workspace root for import resolution and the child cwd. */
  workspaceRoot: string;
  /** Output dir that holds the per-run meta file. */
  outDir: string;
  /** Emitted scripts dir for this run (`JAIPH_SCRIPTS`). */
  scriptsDir: string;
  /**
   * Serialized module graph the runner deserializes instead of re-loading from
   * disk. Present for the interactive and server paths; absent for `jaiph run
   * --raw`, which loads the graph in the runner itself.
   */
  graphFile?: string;
  /** Entry def symbol to run. */
  def: string;
  /** Positional args forwarded to the entry def. */
  args: string[];
  /** Resolved `--env` grant (names + values handed off out of band). */
  extraEnv: Record<string, string>;
  /** Effective config resolved from module metadata. */
  effectiveConfig: JaiphConfig;
  /** Child stdio: `pipe` to read events, `inherit` for `--raw` embedding. */
  stdio: "pipe" | "inherit";
  /** Run id shared with the runner's journal (`JAIPH_RUN_ID`). */
  runId: string;
  /** Called with the configured timeout (seconds) if the wall-clock timeout fires. */
  onTimeout?: (timeoutSec: number) => void;
  /**
   * Install process SIGINT/SIGTERM handlers that terminate the run's process
   * tree, removed when the run settles. Only interactive `jaiph run` opts in; a
   * long-lived server (`jaiph serve` / `jaiph mcp`) must not add a per-call
   * process signal handler and cancels through {@link HostRun.cancel} instead.
   */
  manageSignals?: boolean;
}

/** Terminal result of one host run, with the durable run-dir pointers. */
export interface HostRunResult {
  status: number;
  signal: NodeJS.Signals | null;
  /** Absolute run dir under `.jaiph/runs/`, when the runner wrote its meta file. */
  runDir?: string;
  /** Absolute `run_summary.jsonl` path, when discoverable. */
  summaryFile?: string;
}

/** A spawned host run: the child, its settled result, and a cancel handle. */
export interface HostRun {
  child: ChildProcess;
  done: Promise<HostRunResult>;
  /** Terminate the run on demand (SIGINT, then SIGKILL after a grace period). */
  cancel: () => void;
  /**
   * The exact environment the child runs under. Callers read it after launch
   * for the `JAIPH_DEBUG` posture (interactive footer) and as the name-based
   * credential-redaction env (server result text). The off-process chain key
   * is never on it (only its file path), and ungranted host secrets are absent.
   */
  runtimeEnv: Record<string, string | undefined>;
}

/**
 * Prepare and spawn one workflow leader — the single host-execution path shared
 * by `jaiph run`, `jaiph run --raw`, `jaiph serve`, and `jaiph mcp`.
 *
 * This module owns everything common to those callers: runner env construction
 * (`JAIPH_SOURCE_ABS` / `JAIPH_RUN_ID` / `JAIPH_SCRIPTS` / optional
 * `JAIPH_MODULE_GRAPH_FILE`), the per-run audit-chain key (generated host-side,
 * handed to the trusted runner through an off-process file, persisted beside the
 * journal once the run dir is known), the `--env` grant file, the meta file, the
 * parent-enforced wall-clock timeout, and cleanup of the off-process grant /
 * chain-key files. Callers layer their own concerns on top of `child` (stream
 * wiring, progress rendering, output capture, signal handlers) and read the
 * durable pointers from `done`.
 */
export function launchHostRun(opts: HostRunOptions): HostRun {
  const runtimeEnv = resolveRuntimeEnv(opts.effectiveConfig, opts.workspaceRoot, opts.inputAbs);
  runtimeEnv.JAIPH_SOURCE_ABS = opts.inputAbs;
  runtimeEnv.JAIPH_RUN_ID = opts.runId;
  runtimeEnv.JAIPH_SCRIPTS = opts.scriptsDir;
  if (opts.graphFile) runtimeEnv.JAIPH_MODULE_GRAPH_FILE = opts.graphFile;

  // Per-run audit-chain key: generated host-side, handed to the trusted runner
  // out of band (a private tmpdir file, never on the leader's exec-time env),
  // and persisted beside the journal after the run so read/export boundaries can
  // verify it. `applyChainKeyFile` puts only the file path on the runner env.
  const chainKey = generateChainKey();
  applyChainKeyFile(runtimeEnv, chainKey);
  // `--env` is the grant. Its VALUES stay off the runner process env: the names
  // go on `JAIPH_ENV_GRANT`, the values into an off-process grant file the
  // detached leader reads. Set unconditionally so a stale grant never leaks.
  const { grantFile } = applyEnvGrant(runtimeEnv, opts.extraEnv);

  const metaFile = join(opts.outDir, `.jaiph-run-meta-${opts.runId}.txt`);
  const child = spawnRunProcess([metaFile, opts.def, ...opts.args], {
    cwd: opts.workspaceRoot,
    env: runtimeEnv,
    stdio: opts.stdio,
  });

  // Parent-enforced wall-clock timeout shared by every host caller
  // (`JAIPH_RUN_TIMEOUT`, `0`/unset disables): an over-budget run is terminated
  // without a manual signal.
  const timeoutSec = parseRunTimeoutSeconds(runtimeEnv);
  const runTimeout = armRunTimeout(child, timeoutSec, {
    onTimeout: opts.onTimeout ? () => opts.onTimeout!(timeoutSec) : undefined,
  });
  // Interactive runs kill the detached child on Ctrl-C / SIGTERM; servers cancel
  // per call instead and never add a process signal handler.
  const signalHandlers = opts.manageSignals
    ? setupRunSignalHandlers(child, { forceKillAfterMs: 1500 })
    : undefined;

  const done = waitForRunExit(child).then((exit) => {
    signalHandlers?.remove();
    runTimeout.cancel();
    // The leader removes the grant / chain-key files on read; clean up here too
    // in case the spawn never reached it (each lives in a tmpdir dir of its own).
    if (grantFile) rmSync(dirname(grantFile), { recursive: true, force: true });
    const chainKeyFile = runtimeEnv[CHAIN_KEY_FILE_ENV];
    if (chainKeyFile) rmSync(dirname(chainKeyFile), { recursive: true, force: true });
    const meta = readMetaFields(metaFile, ["run_dir", "summary_file"]);
    const runDir = meta.run_dir;
    const summaryFile = meta.summary_file;
    // Persist the per-run key beside the journal so read/export boundaries verify.
    if (runDir) writeChainKey(runDir, chainKey);
    return { status: exit.status, signal: exit.signal, runDir, summaryFile };
  });

  return { child, done, cancel: () => cancelRunProcess(child), runtimeEnv };
}
