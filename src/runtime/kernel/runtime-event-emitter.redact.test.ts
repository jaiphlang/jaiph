// Redaction at the STEP_END excerpt cut sites that funnel through the emitter: a
// prompt STEP_END (`emitPromptStepEnd`) and a `fold` / comprehension `[i]` group
// node (`runIndexGroup`). Both used to shorten `out_content` to MAX_EMBED *before*
// the emitter redacted it, so a credential straddling that bound leaked its head
// into `run_summary.jsonl` and onto the live `__JAIPH_EVENT__` stream. The excerpt
// is now passed whole and `emitStep` redacts it before bounding, on both copies.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeEventEmitter } from "./runtime-event-emitter";
import { runIndexGroup } from "./run-index-group";
import { MAX_EMBED } from "./runtime-arg-parser";

// A distinctive credential whose 4-char prefix ("sk-c") cannot occur in the `x`
// filler. 25 chars long, placed so 10 chars sit inside the MAX_EMBED bound and the
// tail spills past it.
const SECRET = "sk-cred-streamsecretvalue1";
const PREFIX4 = SECRET.slice(0, 4);
const bigOutStraddlingBound = "x".repeat(MAX_EMBED - 10) + SECRET + "tail";

type Captured = { durable: Record<string, unknown>[]; live: Record<string, unknown>[] };

/** Run `fn` with a journal file + live-stream capture wired to an emitter, and
 *  return both the durable journal lines and the live `__JAIPH_EVENT__` lines. */
async function capture(
  fn: (emitter: RuntimeEventEmitter, runId: string) => Promise<void>,
): Promise<Captured> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-emit-redact-"));
  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });
  const summaryFile = join(root, "run_summary.jsonl");
  const runId = "test-run";
  const emitter = new RuntimeEventEmitter({
    runId,
    runDir,
    env: { SOME_API_TOKEN: SECRET },
    getFrameStack: () => [],
    getAsyncIndices: () => [],
    suppressLiveEvents: false,
  });
  const liveLines: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown as (c: string | Uint8Array) => boolean) = (chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    for (const line of text.split(/\n/)) {
      const i = line.indexOf("__JAIPH_EVENT__ ");
      if (i !== -1) liveLines.push(line.slice(i + "__JAIPH_EVENT__ ".length));
    }
    return true;
  };
  const prevSummaryEnv = process.env.JAIPH_RUN_SUMMARY_FILE;
  process.env.JAIPH_RUN_SUMMARY_FILE = summaryFile;
  try {
    await fn(emitter, runId);
  } finally {
    (process.stderr.write as unknown as typeof process.stderr.write) = originalWrite as typeof process.stderr.write;
    if (prevSummaryEnv === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
    else process.env.JAIPH_RUN_SUMMARY_FILE = prevSummaryEnv;
  }
  const durable = readFileSync(summaryFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const live = liveLines.map((l) => JSON.parse(l) as Record<string, unknown>);
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
  return { durable, live };
}

function stepEndOut(events: Record<string, unknown>[]): string {
  const end = events.find((e) => e.type === "STEP_END" && typeof e.out_content === "string");
  assert.ok(end, "expected a STEP_END with out_content");
  return end!.out_content as string;
}

// AC: a prompt STEP_END excerpt with a credential straddling MAX_EMBED leaks no
// prefix longer than three chars into run_summary.jsonl or the live stream.
test("emitPromptStepEnd redacts out_content before bounding (credential across MAX_EMBED)", async () => {
  const { durable, live } = await capture(async (emitter) => {
    const handle = emitter.emitPromptStepStart("claude", "default", new Map(), "do a thing");
    emitter.emitPromptStepEnd(handle, 0, bigOutStraddlingBound, "");
  });
  for (const [label, events] of [["durable", durable], ["live", live]] as const) {
    const out = stepEndOut(events);
    assert.ok(!out.includes(PREFIX4), `${label} out_content must not carry the credential prefix`);
    assert.ok(out.length <= MAX_EMBED, `${label} out_content must stay bounded to MAX_EMBED`);
  }
});

// AC: the same for a group (`[i]`) excerpt — runIndexGroup's STEP_END.
test("runIndexGroup redacts out_content before bounding (credential across MAX_EMBED)", async () => {
  const { durable, live } = await capture(async (emitter, runId) => {
    await runIndexGroup(
      { emitter, frameStack: [], runId },
      "fold",
      1,
      () => ({ status: 0, out: bigOutStraddlingBound, err: "", outFile: "", errFile: "" }),
      async () => undefined,
    );
  });
  for (const [label, events] of [["durable", durable], ["live", live]] as const) {
    const out = stepEndOut(events);
    assert.ok(!out.includes(PREFIX4), `${label} group out_content must not carry the credential prefix`);
    assert.ok(out.length <= MAX_EMBED, `${label} group out_content must stay bounded to MAX_EMBED`);
  }
});
