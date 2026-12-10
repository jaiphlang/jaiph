import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunEmitter } from "./emitter";
import { reportRunResult, type RunOutcome } from "./report";

const ESC = "\x1b";
const BEL = "\x07";
// Clipboard-write OSC + a cursor-up CSI embedded in untrusted model output.
const PAYLOAD = `start${ESC}]52;c;QUJDRA==${BEL}${ESC}[3Adone`;

function hasDangerByte(s: string): boolean {
  return /[\x1b\x80-\x9f]/.test(s);
}

/** Capture stdout/stderr and force `process.stdout.isTTY` for the duration of `fn`. */
async function withCapture(
  isTTY: boolean,
  fn: () => Promise<void>,
): Promise<{ out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  const origTTY = process.stdout.isTTY;
  const origNoColor = process.env.NO_COLOR;
  (process.stdout.write as unknown as (c: string | Uint8Array) => boolean) = ((c: string | Uint8Array) => {
    out.push(typeof c === "string" ? c : Buffer.from(c).toString("utf8"));
    return true;
  }) as unknown as typeof process.stdout.write;
  (process.stderr.write as unknown as (c: string | Uint8Array) => boolean) = ((c: string | Uint8Array) => {
    err.push(typeof c === "string" ? c : Buffer.from(c).toString("utf8"));
    return true;
  }) as unknown as typeof process.stderr.write;
  (process.stdout as { isTTY?: boolean }).isTTY = isTTY;
  // Neutralize jaiph's own ANSI palette so the only ESC bytes that could appear
  // would come from the untrusted payload, not the PASS/FAIL coloring.
  process.env.NO_COLOR = "1";
  try {
    await fn();
  } finally {
    (process.stdout.write as unknown as typeof process.stdout.write) = origOut as typeof process.stdout.write;
    (process.stderr.write as unknown as typeof process.stderr.write) = origErr as typeof process.stderr.write;
    (process.stdout as { isTTY?: boolean }).isTTY = origTTY;
    if (origNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = origNoColor;
  }
  return { out: out.join(""), err: err.join("") };
}

function baseOutcome(overrides: Partial<RunOutcome>): RunOutcome {
  return {
    capturedStderr: "",
    exitStatus: 0,
    startedAt: Date.now(),
    runtimeEnv: {},
    emitter: createRunEmitter(),
    journalRunId: "r1",
    inputAbs: "/ws/flow.jh",
    workspaceRoot: "/ws",
    runDir: undefined,
    summaryFile: undefined,
    ...overrides,
  };
}

test("reportRunResult: return value is filtered when stdout is a TTY", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-report-tty-"));
  writeFileSync(join(dir, "return_value.txt"), `${PAYLOAD}\n`, "utf8");
  const { out } = await withCapture(true, async () => {
    const status = await reportRunResult(baseOutcome({ runDir: dir }));
    assert.equal(status, 0);
  });
  assert.ok(!hasDangerByte(out), "no ESC or C1 byte reaches the operator's terminal");
  assert.ok(out.includes("startdone"), "the visible return text survives");
});

test("reportRunResult: return value is byte-exact when stdout is a pipe (non-TTY)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-report-pipe-"));
  writeFileSync(join(dir, "return_value.txt"), `${PAYLOAD}\n`, "utf8");
  const { out } = await withCapture(false, async () => {
    const status = await reportRunResult(baseOutcome({ runDir: dir }));
    assert.equal(status, 0);
  });
  // Scripts consume the return value, so a pipe must receive it unchanged.
  assert.ok(out.includes(PAYLOAD), "the raw return value passes through byte-for-byte");
});

test("reportRunResult: failed-step output is filtered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-report-fail-"));
  const summary = join(dir, "run_summary.jsonl");
  const record = {
    type: "STEP_END",
    status: 1,
    out_file: "",
    err_file: "",
    out_content: PAYLOAD,
  };
  writeFileSync(summary, `${JSON.stringify(record)}\n`, "utf8");
  const { err } = await withCapture(false, async () => {
    const status = await reportRunResult(
      baseOutcome({
        capturedStderr: "boom\n",
        exitStatus: 1,
        runDir: dir,
        summaryFile: summary,
      }),
    );
    assert.equal(status, 1);
  });
  assert.ok(err.includes("Output of failed step:"), "the failed-step block is printed");
  assert.ok(!hasDangerByte(err), "no ESC or C1 byte reaches the operator's stderr");
  assert.ok(err.includes("startdone"), "the visible failed-step text survives");
});
