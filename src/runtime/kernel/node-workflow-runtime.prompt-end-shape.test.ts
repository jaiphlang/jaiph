import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// PROMPT_END carries a numeric status and nothing about plan usage: a usage
// limit is an ordinary backend failure (retried on the configured schedule),
// and token usage / cost in the stream's `result` event is not recorded.

const WORKFLOW = ["export def main() {", '  const a = prompt "ping"', "  return a", "}", ""].join("\n");

/** Fake `claude` CLI on PATH: counts calls, prints `stream`, exits `code`. */
function writeFakeClaude(dir: string, stream: string, code: number): void {
  writeFileSync(join(dir, "stream.jsonl"), stream);
  writeFileSync(
    join(dir, "claude"),
    [
      "#!/usr/bin/env bash",
      "cat >/dev/null 2>&1 || true",
      `echo call >> "${dir}/calls.log"`,
      `cat "${dir}/stream.jsonl"`,
      `exit ${code}`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

async function runWithClaude(
  stream: string,
  code: number,
): Promise<{ status: number; calls: number; sleeps: number[]; ends: Array<Record<string, unknown>> }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-prompt-end-shape-"));
  const origPath = process.env.PATH;
  const origSummary = process.env.JAIPH_RUN_SUMMARY_FILE;
  try {
    const jh = join(root, "main.jh");
    writeFileSync(jh, WORKFLOW);
    writeFakeClaude(root, stream, code);
    // commandExists("claude") reads process.env.PATH; the child gets env.PATH.
    process.env.PATH = `${root}${delimiter}${origPath ?? ""}`;
    const sleeps: number[] = [];
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        ...process.env,
        HOME: root,
        CLAUDE_CONFIG_DIR: join(root, ".claude"),
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_AGENT_BACKEND: "claude",
        JAIPH_WORKSPACE: root,
        JAIPH_PROMPT_RETRY_DELAYS: "5,10",
      },
      cwd: root,
      suppressLiveEvents: true,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    process.env.JAIPH_RUN_SUMMARY_FILE = runtime.getSummaryFile();
    const status = await runtime.runMain([]);
    const calls = readFileSync(join(root, "calls.log"), "utf8").split("\n").filter(Boolean).length;
    const ends = readFileSync(join(runtime.getRunDir(), "run_summary.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => e.type === "PROMPT_END");
    return { status, calls, sleeps, ends };
  } finally {
    process.env.PATH = origPath;
    if (origSummary === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
    else process.env.JAIPH_RUN_SUMMARY_FILE = origSummary;
    rmSync(root, { recursive: true, force: true });
  }
}

test("a claude usage-limit failure is retried on the configured schedule with numeric PROMPT_END status", async () => {
  const limit = JSON.stringify({ type: "result", is_error: true, result: "Claude AI usage limit reached|1765741800" });
  const r = await runWithClaude(`${limit}\n`, 1);
  assert.notEqual(r.status, 0, "retries exhausted fails the run");
  assert.equal(r.calls, 3, "one attempt plus one retry per configured delay");
  assert.deepEqual(r.sleeps, [5, 10], "JAIPH_PROMPT_RETRY_DELAYS drives the backoff");
  assert.equal(r.ends.length, 3);
  for (const end of r.ends) {
    assert.equal(end.status, 1);
    assert.equal("resets_at" in end, false);
  }
});

test("a successful claude PROMPT_END has no usage or cost_usd, even when the result event reports them", async () => {
  const stream = [
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "pong" }] } },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "pong",
      total_cost_usd: 0.0123,
      usage: { input_tokens: 12, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 3 },
    },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");
  const r = await runWithClaude(`${stream}\n`, 0);
  assert.equal(r.status, 0);
  assert.equal(r.calls, 1);
  assert.equal(r.ends.length, 1);
  assert.equal(r.ends[0]!.status, 0);
  assert.equal("usage" in r.ends[0]!, false);
  assert.equal("cost_usd" in r.ends[0]!, false);
});
