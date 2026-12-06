import { randomUUID } from "node:crypto";
import { errText } from "../../errors";
import type { McpToolSpec } from "../shared/mcp-tools";
import type { DefCallResult, DefCallContext } from "../shared/workflow-call";
import type { Principal } from "./auth";
import type { RunStatus, RunRecord } from "./types";

/**
 * Parse a record-returning run's canonical-JSON `result_text` into a JSON object.
 * `null` when the text is not a JSON object (e.g. truncated at a byte cap), so the
 * run object still carries its `result_text`.
 */
function parseResultJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  return null;
}

/** A run is in a terminal state once it can never transition again. */
export function isTerminal(status: RunStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled" || status === "interrupted";
}

/** The public run object projected from an in-memory record (never a token). */
export function toRunObject(r: RunRecord): Record<string, unknown> {
  return {
    run_id: r.run_id,
    def: r.def,
    status: r.status,
    started_at: r.started_at,
    ended_at: r.ended_at,
    exit_status: r.exit_status,
    signal: r.signal,
    result_text: r.result_text,
    result_json: r.result_json ?? null,
    run_dir: r.run_dir,
    // Audit identity + correlation on the public run object (never a token).
    principal: r.principal ?? null,
    correlation_id: r.correlation_id ?? null,
  };
}

/** The authenticated identity attached to a run at create time. */
export interface RunIdentity {
  subject: string;
  correlationId: string;
}

/** Live executor hooks forwarded into one run (MCP progress + cancel handle). */
export interface RunHooks {
  onStep?: DefCallContext["onStep"];
  onCancelHandle?: (cancel: () => void) => void;
}

/** A composite idempotency key plus the args hash it reserved. */
export interface Idempotency {
  key: string;
  argsHash: string;
}

/** Result of consulting the idempotency index before a create. */
export type IdempotentLookup =
  | { kind: "replay"; record: RunRecord }
  | { kind: "conflict" }
  | { kind: "none" };

/** The subset of the serve options the registry owns. */
export interface RunRegistryOptions {
  /** Cap on simultaneously-running workflows (callers map `atCapacity` to 429 / isError). */
  maxConcurrent: number;
  /** Current-time source (ISO string). */
  now: () => string;
  /** Execute one workflow; the caller supplies `runId`, `ctx` carries cancel. */
  callTool: (
    spec: McpToolSpec,
    args: Record<string, string>,
    runId: string,
    ctx: DefCallContext,
  ) => Promise<DefCallResult>;
  /** Run-id source, injectable for tests. Defaults to `randomUUID`. */
  newRunId?: () => string;
  /** Persist a run's public record beside its journal at finalize. Defaults to a no-op. */
  persistRun?: (record: RunRecord) => void;
  /** Max completed (terminal) runs kept in memory; `0` disables count eviction. */
  retainRuns?: number;
  /** Max age (s) of a completed run before eviction; `0` disables age eviction. */
  retainAgeSec?: number;
  /** Resolve a still-running run's host-side run directory (cached per record). */
  resolveRunDir?: (record: RunRecord) => string | null;
  /** Remove a finished run's on-disk directory (artifacts + nested runs). Defaults to a no-op. */
  removeRunDir?: (dir: string) => void;
  /** Records reconstructed from the durable runs tree at startup (oldest-first). */
  initialRuns?: RunRecord[];
}

/**
 * The in-memory run registry: the one owner of run state for `jaiph serve`. It
 * hides the concurrency cap, the cancel-before-spawn race, eviction, idempotency
 * reservation, durable persistence, and per-principal ownership filtering, so the
 * HTTP handler and route modules only ever ask it to start / look up / list /
 * cancel runs. Shared by the REST create-run endpoint and the MCP `tools/call`
 * bridge, so a run from either transport counts against the same cap and obeys
 * the same cancellation rules.
 */
export class RunRegistry {
  /** In-memory run registry, keyed by run id. */
  readonly runs = new Map<string, RunRecord>();
  private orderCounter = 0;
  /**
   * Composite idempotency key (`principal\ndef\nkey`) → run id. Reserved
   * synchronously at create time and consulted before spawning, so a repeated
   * create with the same key returns the original run instead of starting a
   * duplicate. Rebuilt from reconstructed records at startup; entries are dropped
   * when their run is evicted.
   */
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly opts: RunRegistryOptions;
  private readonly newRunId: () => string;

  constructor(opts: RunRegistryOptions) {
    this.opts = opts;
    this.newRunId = opts.newRunId ?? randomUUID;
    // Seed the registry from durable state so a restart does not lose run ids.
    for (const record of opts.initialRuns ?? []) {
      record.order = this.orderCounter++;
      this.runs.set(record.run_id, record);
      if (record.idempotency_key) this.idempotencyIndex.set(record.idempotency_key, record.run_id);
    }
  }

  /**
   * Register and launch one run through the injected executor. Enforces the
   * concurrency cap up front (returns `{ atCapacity: true }` so each caller maps
   * its own error shape), records the run so it is inspectable and cancellable,
   * reserves the idempotency key synchronously (before any await, so a concurrent
   * retry sees this run rather than racing a duplicate), and finalizes it when the
   * executor settles. `done` never rejects.
   */
  start(
    spec: McpToolSpec,
    args: Record<string, string>,
    identity: RunIdentity,
    hooks?: RunHooks,
    idempotency?: Idempotency,
  ): { record: RunRecord; done: Promise<void> } | { atCapacity: true } {
    if (this.inFlight() >= this.opts.maxConcurrent) return { atCapacity: true };
    const runId = this.newRunId();
    const record: RunRecord = {
      run_id: runId,
      def: spec.def,
      status: "running",
      started_at: this.opts.now(),
      ended_at: null,
      exit_status: null,
      signal: null,
      result_text: null,
      result_json: null,
      run_dir: null,
      cancelled: false,
      order: this.orderCounter++,
      // Attach the authenticated identity at create time: this is the run's
      // owner (inspect/cancel scope), audit subject, and idempotency scope.
      principal: identity.subject,
      correlation_id: identity.correlationId || undefined,
    };
    this.runs.set(runId, record);
    // The per-call start banner (workflow, run_id, principal, correlation) is
    // emitted once by `callDef` through the operator log, so it is not logged
    // again here — otherwise the start would appear twice.
    const ctx: DefCallContext = {
      onStep: hooks?.onStep,
      // Identity for the detached telemetry export (OTLP resource attrs + Sentry
      // tags). Never a token — only the audit subject and correlation id.
      principal: identity.subject,
      correlationId: identity.correlationId || undefined,
      onCancelHandle: (cancelFn) => {
        // Wrap so every cancel path (REST /runs/.../cancel, MCP
        // notifications/cancelled, SSE hangup, cancelAll) marks the shared
        // record before killing the child — otherwise an MCP-only cancel would
        // finalize as `failed` instead of `cancelled`.
        const cancel = (): void => {
          record.cancelled = true;
          cancelFn();
        };
        record.cancel = cancel;
        // A cancel may arrive before the child spawns; honor it now.
        if (record.cancelled) cancel();
        hooks?.onCancelHandle?.(cancel);
      },
    };
    // Reserve the key now (synchronously, before any await) so a concurrent retry
    // sees this run rather than racing to start a duplicate.
    if (idempotency) {
      record.idempotency_key = idempotency.key;
      record.args_hash = idempotency.argsHash;
      this.idempotencyIndex.set(idempotency.key, runId);
    }
    const done = this.opts
      .callTool(spec, args, runId, ctx)
      .then((result) => this.finalize(record, result, spec.outputSchema !== undefined))
      .catch((err) => this.finalizeError(record, err));
    return { record, done };
  }

  /**
   * Look up a run visible to `principal`. A run the principal does not own (and
   * cannot see all of) is indistinguishable from a nonexistent one, so
   * cross-principal access returns `undefined` rather than leaking existence.
   */
  get(id: string, principal: Principal): RunRecord | undefined {
    const record = this.runs.get(id);
    if (!record) return undefined;
    if (!principal.ownsAllRuns && record.principal !== principal.subject) return undefined;
    return record;
  }

  /**
   * One newest-first page of the runs visible to `principal`. Order is stable: the
   * monotonic `order` field is unique and never reused. `total` is the full count
   * of visible runs so a caller can page through them.
   */
  list(principal: Principal, page: { limit: number; offset: number }): { runs: RunRecord[]; total: number } {
    const visible = [...this.runs.values()].filter((r) => principal.ownsAllRuns || r.principal === principal.subject);
    const sorted = visible.sort((a, b) => b.order - a.order);
    return { runs: sorted.slice(page.offset, page.offset + page.limit), total: sorted.length };
  }

  /**
   * Consult the idempotency index for a prior run under `key`: a replay (same
   * key, same args), a conflict (same key, changed args), or none (fresh, with any
   * stale index entry for an evicted run dropped so the caller creates afresh).
   */
  findIdempotent(key: string, argsHash: string): IdempotentLookup {
    const existingId = this.idempotencyIndex.get(key);
    const existing = existingId ? this.runs.get(existingId) : undefined;
    if (existing) {
      if (existing.args_hash !== argsHash) return { kind: "conflict" };
      return { kind: "replay", record: existing };
    }
    // Stale index entry (its run was evicted): drop it and create fresh.
    if (existingId) this.idempotencyIndex.delete(key);
    return { kind: "none" };
  }

  /** Mark a run cancelled and invoke its child terminator (no-op if unknown). */
  cancel(id: string): void {
    const record = this.runs.get(id);
    if (!record) return;
    record.cancelled = true;
    record.cancel?.();
  }

  /**
   * Remove a terminal run: delete its on-disk directory (its artifacts and any
   * nested runs' directories under it) through the injected `removeRunDir`, then
   * drop its in-memory record and idempotency-index entry so its key is free to
   * reuse. A non-terminal run (`"active"`) or an unknown id (`"unknown"`) is left
   * entirely untouched — the record and its files are never removed mid-run — so
   * the caller can answer `409` / `404` from the result.
   */
  delete(id: string): "deleted" | "active" | "unknown" {
    const record = this.runs.get(id);
    if (!record) return "unknown";
    if (!isTerminal(record.status)) return "active";
    const dir = this.runDir(record);
    if (dir) this.opts.removeRunDir?.(dir);
    this.evict(record);
    return "deleted";
  }

  /** Number of runs still executing (drives the concurrency cap + healthz). */
  inFlight(): number {
    let n = 0;
    for (const r of this.runs.values()) if (r.status === "running") n += 1;
    return n;
  }

  /** Cancel every still-running run (second-signal shutdown: child + container teardown). */
  cancelAll(): void {
    for (const record of this.runs.values()) {
      if (record.status === "running") {
        record.cancelled = true;
        record.cancel?.();
      }
    }
  }

  /**
   * Host-side run dir for a record: its own `run_dir` (set at finalize), else the
   * cached mid-run resolution, else one injected-resolver scan whose result is
   * cached on the record — repeated polls never rescan the runs tree. A hit is
   * cached as `resolvedRunDir`; a miss is cached (as `runDirMissCached`) only once
   * the run is terminal, since a still-running run's dir may still appear on a
   * later poll while a terminal run with no dir will never gain one.
   */
  runDir(record: RunRecord): string | null {
    if (record.run_dir) return record.run_dir;
    if (record.resolvedRunDir) return record.resolvedRunDir;
    if (record.runDirMissCached) return null;
    const dir = this.opts.resolveRunDir ? this.opts.resolveRunDir(record) : null;
    if (dir) {
      record.resolvedRunDir = dir;
    } else if (isTerminal(record.status)) {
      record.runDirMissCached = true;
    }
    return dir;
  }

  private finalize(record: RunRecord, result: DefCallResult, returnsRecord: boolean): void {
    record.ended_at = this.opts.now();
    record.exit_status = result.exitStatus ?? null;
    record.signal = result.signal ?? null;
    record.result_text = result.text;
    // A record-returning def's text is canonical JSON; expose the parsed record as
    // a JSON value too (null for other returns, a failure, or unparseable text).
    record.result_json = returnsRecord && !result.isError ? parseResultJson(result.text) : null;
    record.run_dir = result.runDir ?? null;
    record.status = record.cancelled ? "cancelled" : result.isError ? "failed" : "succeeded";
    // Persist the public record beside the journal before eviction, so a restart
    // can reload this terminal run (and its idempotency key).
    this.opts.persistRun?.(record);
    this.evictCompleted();
  }

  private finalizeError(record: RunRecord, err: unknown): void {
    record.ended_at = this.opts.now();
    record.result_text = errText(err);
    record.status = record.cancelled ? "cancelled" : "failed";
    this.opts.persistRun?.(record);
    this.evictCompleted();
  }

  /**
   * Drop terminal records past the retention limits so the registry cannot grow
   * without bound over a long-lived server. Active runs are never touched, and
   * only the in-memory record is removed — the durable journal and artifacts on
   * disk are the operator's to prune. Called after every run finalizes.
   */
  private evictCompleted(): void {
    const ageSec = this.opts.retainAgeSec ?? 0;
    if (ageSec > 0) {
      const cutoff = Date.parse(this.opts.now()) - ageSec * 1000;
      for (const r of this.runs.values()) {
        if (!isTerminal(r.status) || !r.ended_at) continue;
        const ended = Date.parse(r.ended_at);
        if (Number.isFinite(ended) && ended < cutoff) this.evict(r);
      }
    }
    const max = this.opts.retainRuns ?? 0;
    if (max > 0) {
      // Oldest terminal records first (ascending `order`); keep the newest `max`.
      const terminal = [...this.runs.values()].filter((r) => isTerminal(r.status)).sort((a, b) => a.order - b.order);
      for (let i = 0; i < terminal.length - max; i += 1) this.evict(terminal[i]);
    }
  }

  /**
   * Drop one record from the in-memory registry and its idempotency index entry,
   * so the index cannot grow past the retained-run set. The durable `run.json` /
   * journal on disk are untouched (the operator's to prune).
   */
  private evict(record: RunRecord): void {
    this.runs.delete(record.run_id);
    if (record.idempotency_key && this.idempotencyIndex.get(record.idempotency_key) === record.run_id) {
      this.idempotencyIndex.delete(record.idempotency_key);
    }
  }
}
