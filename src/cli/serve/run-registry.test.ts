import test from "node:test";
import assert from "node:assert/strict";
import { RunRegistry, type RunRegistryOptions } from "./run-registry";
import type { McpToolSpec } from "../shared/mcp-tools";
import type { DefCallResult, DefCallContext } from "../shared/workflow-call";
import type { Capability, Principal } from "./auth";

const SPEC: McpToolSpec = {
  name: "build",
  def: "build",
  description: "Builds the target.",
  params: ["target"],
  inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"], additionalProperties: false },
};

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function principal(subject: string, ownsAllRuns: boolean): Principal {
  return { subject, capabilities: new Set<Capability>(), ownsAllRuns };
}

function makeRegistry(overrides?: Partial<RunRegistryOptions>): RunRegistry {
  return new RunRegistry({
    maxConcurrent: overrides?.maxConcurrent ?? 4,
    now: overrides?.now ?? (() => "2026-07-24T00:00:00.000Z"),
    callTool: overrides?.callTool ?? (async () => ({ text: "done", isError: false, exitStatus: 0 })),
    newRunId: overrides?.newRunId,
    persistRun: overrides?.persistRun,
    retainRuns: overrides?.retainRuns,
    retainAgeSec: overrides?.retainAgeSec,
    resolveRunDir: overrides?.resolveRunDir,
    removeRunDir: overrides?.removeRunDir,
    initialRuns: overrides?.initialRuns,
  });
}

const ident = (subject: string): { subject: string; correlationId: string } => ({ subject, correlationId: "" });

test("concurrency cap: starts up to maxConcurrent, then reports atCapacity until one frees", async () => {
  const gate = deferred<DefCallResult>();
  let n = 0;
  const reg = makeRegistry({ maxConcurrent: 1, newRunId: () => `run-${n++}`, callTool: () => gate.promise });

  const first = reg.start(SPEC, { target: "x" }, ident("alice"));
  assert.ok("record" in first, "first run starts");
  assert.equal(reg.inFlight(), 1);

  const second = reg.start(SPEC, { target: "y" }, ident("alice"));
  assert.ok("atCapacity" in second, "a second run over the cap is atCapacity");

  // Free the slot; capacity returns.
  gate.resolve({ text: "ok", isError: false, exitStatus: 0 });
  await (first as { done: Promise<void> }).done;
  assert.equal(reg.inFlight(), 0);
  const third = reg.start(SPEC, { target: "z" }, ident("alice"));
  assert.ok("record" in third, "a run starts again once the slot frees");
});

test("cancel before spawn: a cancel that arrives before the child handle registers fires immediately on spawn", async () => {
  const gate = deferred<DefCallResult>();
  let registerHandle: ((fn: () => void) => void) | undefined;
  let childKilled = false;
  const reg = makeRegistry({
    maxConcurrent: 2,
    newRunId: () => "run-0",
    // Simulate a slow spawn: capture the registry's onCancelHandle to call later.
    callTool: (_s, _a, _id, ctx: DefCallContext) => {
      registerHandle = ctx.onCancelHandle;
      return gate.promise;
    },
  });

  const started = reg.start(SPEC, { target: "x" }, ident("alice"));
  assert.ok("record" in started);
  const record = (started as { record: { run_id: string; cancelled: boolean; status: string } }).record;

  // Cancel before the child spawns: the terminator is not registered yet.
  reg.cancel(record.run_id);
  assert.equal(record.cancelled, true, "the record is marked cancelled synchronously");
  assert.equal(childKilled, false, "nothing to kill yet (no child spawned)");

  // The child spawns and registers its terminator; the pending cancel fires now.
  registerHandle!(() => {
    childKilled = true;
  });
  assert.equal(childKilled, true, "the pending cancel kills the child the moment it spawns");

  gate.resolve({ text: "", isError: true, exitStatus: 1 });
  await (started as { done: Promise<void> }).done;
  assert.equal(record.status, "cancelled", "a cancelled run finalizes as cancelled, not failed");
});

test("idempotent replay: same key + args replays the original; changed args is a conflict", () => {
  const reg = makeRegistry({ maxConcurrent: 5, newRunId: () => "run-0" });
  const key = "alice\nbuild\nk1";

  assert.deepEqual(reg.findIdempotent(key, "hash-1"), { kind: "none" }, "no prior run under the key");

  const started = reg.start(SPEC, { target: "x" }, ident("alice"), undefined, { key, argsHash: "hash-1" });
  assert.ok("record" in started);
  const record = (started as { record: unknown }).record;

  const replay = reg.findIdempotent(key, "hash-1");
  assert.equal(replay.kind, "replay");
  assert.equal(replay.kind === "replay" && replay.record, record, "replay returns the original record");

  assert.equal(reg.findIdempotent(key, "hash-2").kind, "conflict", "same key with changed args is a conflict");
});

test("delete: a terminal run drops its record + idempotency entry and removes its dir; its key is free to reuse", async () => {
  const removed: string[] = [];
  const reg = makeRegistry({
    newRunId: () => "run-0",
    resolveRunDir: () => "/runs/2026/run-0",
    removeRunDir: (dir) => removed.push(dir),
  });
  const key = "alice\nbuild\nk1";
  const started = reg.start(SPEC, { target: "x" }, ident("alice"), undefined, { key, argsHash: "hash-1" });
  assert.ok("record" in started);
  await (started as { done: Promise<void> }).done;
  const id = (started as { record: { run_id: string } }).record.run_id;

  assert.equal(reg.findIdempotent(key, "hash-1").kind, "replay", "the key resolves to the run before delete");

  assert.equal(reg.delete(id), "deleted", "a terminal run is deleted");
  assert.deepEqual(removed, ["/runs/2026/run-0"], "the run's on-disk directory is removed exactly once");
  assert.equal(reg.get(id, principal("alice", true)), undefined, "the record is gone from the registry");
  assert.equal(reg.findIdempotent(key, "hash-1").kind, "none", "the idempotency key is free to reuse after delete");
});

test("delete: a still-running run is left untouched and reported active (its record and dir never removed)", () => {
  const gate = deferred<DefCallResult>();
  const removed: string[] = [];
  const reg = makeRegistry({
    newRunId: () => "run-0",
    callTool: () => gate.promise,
    resolveRunDir: () => "/runs/2026/run-0",
    removeRunDir: (dir) => removed.push(dir),
  });
  const started = reg.start(SPEC, { target: "x" }, ident("alice"));
  assert.ok("record" in started);
  const id = (started as { record: { run_id: string } }).record.run_id;

  assert.equal(reg.delete(id), "active", "a non-terminal run cannot be deleted");
  assert.deepEqual(removed, [], "no directory is removed for a running run");
  assert.ok(reg.get(id, principal("alice", true)), "the running record is still present");

  gate.resolve({ text: "ok", isError: false, exitStatus: 0 });
});

test("delete: an unknown id is reported unknown and removes nothing", () => {
  const removed: string[] = [];
  const reg = makeRegistry({ removeRunDir: (dir) => removed.push(dir) });
  assert.equal(reg.delete("nope"), "unknown");
  assert.deepEqual(removed, []);
});

test("cross-principal get: a run is invisible to another principal, visible to its owner and an owns-all principal", () => {
  const reg = makeRegistry({ newRunId: () => "run-0" });
  const started = reg.start(SPEC, { target: "x" }, ident("alice"));
  assert.ok("record" in started);
  const record = (started as { record: unknown }).record;
  const id = (record as { run_id: string }).run_id;

  assert.equal(reg.get(id, principal("bob", false)), undefined, "another principal cannot see the run (not even its existence)");
  assert.equal(reg.get(id, principal("alice", false)), record, "the owner sees its own run");
  assert.equal(reg.get(id, principal("operator", true)), record, "an owns-all principal sees every run");
});
