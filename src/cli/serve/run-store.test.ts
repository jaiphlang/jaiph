import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunRecord } from "./handler";
import {
  INTERRUPTED_RESULT_TEXT,
  PUBLIC_RUN_FILE,
  SERVE_MANAGED_MARKER,
  TAMPERED_RESULT_TEXT,
  hashArgs,
  loadPersistedRuns,
  markServeManaged,
  persistRunRecord,
  removeRunDir,
} from "./run-store";
import { RUN_SUMMARY } from "./runfiles";
import { writeChainKey } from "../../runtime";

const NOW = "2026-07-27T12:00:00.000Z";

function makeRunDir(root: string, dateTime: string): string {
  const [date, time] = dateTime.split("/");
  const dir = join(root, date, time);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJournal(dir: string, runId: string, def: string, terminal: boolean): void {
  const lines = [
    JSON.stringify({ type: "RUN_START", def, run_id: runId, ts: "2026-07-27T11:00:00.000Z", event_version: 1 }),
  ];
  if (terminal) {
    lines.push(JSON.stringify({ type: "RUN_END", def, run_id: runId, ts: "2026-07-27T11:00:05.000Z", event_version: 1 }));
  }
  writeFileSync(join(dir, RUN_SUMMARY), lines.join("\n") + "\n");
}

function terminalRecord(runId: string, runDir: string, over?: Partial<RunRecord>): RunRecord {
  return {
    run_id: runId,
    def: "build",
    status: "succeeded",
    started_at: "2026-07-27T11:00:00.000Z",
    ended_at: "2026-07-27T11:00:05.000Z",
    exit_status: 0,
    signal: null,
    result_text: "built",
    result_json: null,
    run_dir: runDir,
    cancelled: false,
    order: 0,
    ...over,
  };
}

test("hashArgs is order-independent and value-sensitive", () => {
  assert.equal(hashArgs({ a: "1", b: "2" }), hashArgs({ b: "2", a: "1" }));
  assert.notEqual(hashArgs({ a: "1" }), hashArgs({ a: "2" }));
});

test("persist then load round-trips a terminal run (with its idempotency key)", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/11-00-00-tools");
    writeJournal(dir, "run-a", "build", true);
    persistRunRecord(terminalRecord("run-a", dir, { idempotency_key: "p\nbuild\nk1", args_hash: "h1", principal: "p" }));
    assert.ok(existsSync(join(dir, PUBLIC_RUN_FILE)), "run.json written beside the journal");

    const [rec] = loadPersistedRuns(root, NOW);
    assert.equal(rec.run_id, "run-a");
    assert.equal(rec.status, "succeeded");
    assert.equal(rec.result_text, "built");
    assert.equal(rec.run_dir, dir);
    assert.equal(rec.idempotency_key, "p\nbuild\nk1");
    assert.equal(rec.args_hash, "h1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run with a journal but no run.json is reconciled to interrupted and persisted", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/11-30-00-tools");
    // No run.json — the server died while this run was still running. The serve
    // marker is what identifies this as a run this server owns and may reconcile.
    writeJournal(dir, "run-b", "slow", false);
    markServeManaged(dir);

    const [rec] = loadPersistedRuns(root, NOW);
    assert.equal(rec.status, "interrupted", "no longer reported as running");
    assert.equal(rec.run_id, "run-b");
    assert.equal(rec.def, "slow");
    assert.equal(rec.ended_at, NOW);
    assert.equal(rec.result_text, INTERRUPTED_RESULT_TEXT);
    // The reconciliation is durable: run.json now exists and a second load is stable.
    assert.ok(existsSync(join(dir, PUBLIC_RUN_FILE)), "reconciled record persisted");
    const persisted = JSON.parse(readFileSync(join(dir, PUBLIC_RUN_FILE), "utf8"));
    assert.equal(persisted.status, "interrupted");
    const [again] = loadPersistedRuns(root, "2026-07-27T23:00:00.000Z");
    assert.equal(again.status, "interrupted");
    assert.equal(again.ended_at, NOW, "ended_at fixed at first reconciliation, not re-stamped");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("even a run whose journal reached RUN_END is interrupted when no record was committed", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/11-45-00-tools");
    writeJournal(dir, "run-c", "build", true); // journal is complete, but run.json never written
    markServeManaged(dir); // owned by this server (died before committing run.json)
    const [rec] = loadPersistedRuns(root, NOW);
    assert.equal(rec.status, "interrupted", "outcome is unknown without a committed record — not silently succeeded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run dir created by `jaiph run` (no run.json, no serve marker) is left untouched", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/11-15-00-tools");
    // A plain `jaiph run` (or a run of a still-live process) writes a journal but
    // never a run.json and carries no serve ownership marker.
    writeJournal(dir, "run-foreign", "build", false);

    const recs = loadPersistedRuns(root, NOW);
    assert.deepEqual(recs, [], "a dir this server does not own is not loaded");
    // Startup wrote nothing into it — not a run.json, not a reconciliation.
    assert.ok(!existsSync(join(dir, PUBLIC_RUN_FILE)), "no run.json stamped into a foreign run dir");
    assert.ok(!existsSync(join(dir, SERVE_MANAGED_MARKER)), "no marker stamped into a foreign run dir");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loadPersistedRuns applies the retention cap while loading, keeping the newest and not reconciling older marker dirs", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    // Three owned, not-yet-finalized runs (marker, no run.json), oldest-first.
    const oldest = makeRunDir(root, "2026-07-27/09-00-00-tools");
    writeJournal(oldest, "r-old", "build", false);
    markServeManaged(oldest);
    const middle = makeRunDir(root, "2026-07-27/10-00-00-tools");
    writeJournal(middle, "r-mid", "build", false);
    markServeManaged(middle);
    const newest = makeRunDir(root, "2026-07-27/11-00-00-tools");
    writeJournal(newest, "r-new", "build", false);
    markServeManaged(newest);

    // Cap of 2 keeps the two newest; the oldest is not loaded and not reconciled.
    const recs = loadPersistedRuns(root, NOW, 2);
    assert.deepEqual(recs.map((r) => r.run_id), ["r-mid", "r-new"], "newest `maxRuns` kept, oldest-first");
    assert.ok(!existsSync(join(oldest, PUBLIC_RUN_FILE)), "the capped-out dir is not reconciled (no run.json written)");
    assert.ok(existsSync(join(middle, PUBLIC_RUN_FILE)), "a kept marker dir is reconciled and persisted");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loadPersistedRuns returns records oldest-first and skips dirs without a journal", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const older = makeRunDir(root, "2026-07-26/09-00-00-tools");
    writeJournal(older, "old", "build", true);
    persistRunRecord(terminalRecord("old", older));
    const newer = makeRunDir(root, "2026-07-27/09-00-00-tools");
    writeJournal(newer, "new", "build", true);
    persistRunRecord(terminalRecord("new", newer));
    // A directory with neither journal nor run.json is ignored.
    mkdirSync(join(root, "2026-07-27", "10-00-00-empty"), { recursive: true });

    const recs = loadPersistedRuns(root, NOW);
    assert.deepEqual(recs.map((r) => r.run_id), ["old", "new"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Finding H-3: run listing must not silently trust a broken/forged journal.
test("a run with a persisted key whose journal fails keyed verification is surfaced as failed", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/12-00-00-tools");
    // Journal carries no valid keyed chain (the pre-fix / tampered shape).
    writeJournal(dir, "run-t", "build", true);
    persistRunRecord(terminalRecord("run-t", dir)); // run.json says "succeeded"
    // The host persisted a key for this run, so the listing boundary can verify.
    writeChainKey(dir, "k".repeat(64));

    const [rec] = loadPersistedRuns(root, NOW);
    assert.equal(rec.status, "failed", "a run that fails integrity verification is not served as succeeded");
    assert.equal(rec.result_text, TAMPERED_RESULT_TEXT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the same journal loads unchanged when no key was persisted (cannot verify → do not block)", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/12-05-00-tools");
    writeJournal(dir, "run-u", "build", true);
    persistRunRecord(terminalRecord("run-u", dir));
    // No writeChainKey → unverifiable legacy run stays as recorded.
    const [rec] = loadPersistedRuns(root, NOW);
    assert.equal(rec.status, "succeeded");
    assert.equal(rec.result_text, "built");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an absent runs root yields an empty registry, and persist is a no-op without a run dir", () => {
  assert.deepEqual(loadPersistedRuns(join(tmpdir(), "does-not-exist-jaiph"), NOW), []);
  // No throw when the record has no run_dir.
  persistRunRecord(terminalRecord("x", "" as unknown as string, { run_dir: null }));
});

test("removeRunDir deletes a run's tree, including its artifacts and nested runs", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  try {
    const dir = makeRunDir(root, "2026-07-27/13-00-00-tools");
    writeJournal(dir, "run-del", "build", true);
    mkdirSync(join(dir, "artifacts"), { recursive: true });
    writeFileSync(join(dir, "artifacts", "result.txt"), "payload");
    mkdirSync(join(dir, "nested", "deep"), { recursive: true });
    writeFileSync(join(dir, "nested", "deep", "inner.txt"), "inner");

    removeRunDir(root, dir);
    assert.equal(existsSync(dir), false, "the whole run directory is gone");
    assert.equal(existsSync(root), true, "the runs root itself is untouched");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("removeRunDir unlinks a symlink inside the run dir as a link, leaving its target untouched", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  // A sensitive tree the symlink points at, created OUTSIDE the runs root.
  const outside = mkdtempSync(join(tmpdir(), "jaiph-outside-"));
  try {
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "do not delete me");
    const dir = makeRunDir(root, "2026-07-27/13-05-00-tools");
    writeJournal(dir, "run-link", "build", true);
    // A symlink inside the run dir pointing outside the runs root.
    symlinkSync(outside, join(dir, "escape"));

    removeRunDir(root, dir);
    assert.equal(existsSync(dir), false, "the run directory (and the symlink within it) is removed");
    assert.equal(existsSync(secret), true, "the symlink's target outside the runs root is untouched");
    assert.equal(readFileSync(secret, "utf8"), "do not delete me", "the target file is unchanged");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("removeRunDir refuses a path outside the runs root (root itself, a sibling, or a symlinked run dir)", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-runstore-"));
  const outside = mkdtempSync(join(tmpdir(), "jaiph-outside-"));
  try {
    writeFileSync(join(outside, "keep.txt"), "keep");

    // The runs root itself is never removable.
    removeRunDir(root, root);
    assert.equal(existsSync(root), true, "the runs root is not removed");

    // A sibling of the runs root (…/.. escape) is refused.
    removeRunDir(root, outside);
    assert.equal(existsSync(join(outside, "keep.txt")), true, "a path outside the runs root is not removed");

    // A run dir that is itself a symlink pointing outside is refused (real-path
    // containment fails, so the removal never follows the link out).
    const linkDir = join(root, "linked-run");
    symlinkSync(outside, linkDir);
    removeRunDir(root, linkDir);
    assert.equal(existsSync(join(outside, "keep.txt")), true, "a symlinked run_dir cannot redirect the removal outside");
    assert.equal(lstatSync(linkDir).isSymbolicLink(), true, "the symlink itself is left in place (never followed)");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
