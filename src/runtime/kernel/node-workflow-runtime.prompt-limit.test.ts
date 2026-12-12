import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// A usage limit ends the prompt with PROMPT_END status `limit` after one
// attempt; every other failure keeps the retry schedule.

const LIMIT_RESULT = JSON.stringify({
  type: "result",
  is_error: true,
  result: "Claude AI usage limit reached|1798761600",
});

/** Fake `claude` CLI on PATH: logs each call, prints `line`, exits 1. */
function writeFakeClaude(binDir: string, callsLog: string, line: string): void {
  writeFileSync(
    join(binDir, "claude"),
    [
      "#!/usr/bin/env bash",
      "cat >/dev/null 2>&1 || true",
      `echo call >> "${callsLog}"`,
      `printf '%s\\n' '${line}'`,
      "exit 1",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

/** The journal path is read from process.env (see prompt-retry tests). */
async function withSummaryEnv<T>(summaryFile: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.JAIPH_RUN_SUMMARY_FILE;
  process.env.JAIPH_RUN_SUMMARY_FILE = summaryFile;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
    else process.env.JAIPH_RUN_SUMMARY_FILE = prev;
  }
}

function promptEnds(runDir: string): Array<Record<string, unknown>> {
  return readFileSync(join(runDir, "run_summary.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((e) => e.type === "PROMPT_END");
}

const CATCH_WORKFLOW = [
  "def inner() {",
  '  prompt "x"',
  "}",
  "",
  "export def main() {",
  "  inner() catch (failure) {",
  "    return failure",
  "  }",
  "}",
  "",
].join("\n");

async function runWithClaude(line: string): Promise<{ calls: number; sleeps: number[]; ends: Array<Record<string, unknown>>; returned: string }> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-prompt-limit-claude-"));
  const origPath = process.env.PATH;
  try {
    const jh = join(root, "main.jh");
    writeFileSync(jh, CATCH_WORKFLOW);
    const callsLog = join(root, "calls.log");
    writeFakeClaude(root, callsLog, line);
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
      },
      cwd: root,
      suppressLiveEvents: true,
      promptRetryDelays: [10, 20],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const status = await withSummaryEnv(runtime.getSummaryFile(), () => runtime.runMain([]));
    assert.equal(status, 0, "catch recovers the failed prompt");
    const returnFile = join(runtime.getRunDir(), "return_value.txt");
    const returned = existsSync(returnFile) ? readFileSync(returnFile, "utf8") : "";
    const calls = readFileSync(callsLog, "utf8").split("\n").filter(Boolean).length;
    return { calls, sleeps, ends: promptEnds(runtime.getRunDir()), returned };
  } finally {
    process.env.PATH = origPath;
    rmSync(root, { recursive: true, force: true });
  }
}

test("prompt limit: claude usage-limit message → one attempt, PROMPT_END status limit with resets_at", async () => {
  const r = await runWithClaude(LIMIT_RESULT);
  assert.equal(r.calls, 1, "a usage limit is not retried");
  assert.deepEqual(r.sleeps, []);
  assert.equal(r.ends.length, 1);
  assert.equal(r.ends[0]!.status, "limit");
  assert.equal(r.ends[0]!.resets_at, "2027-01-01T00:00:00Z");
  assert.match(r.returned, /^prompt usage limit reached \(claude\); resets at 2027-01-01T00:00:00Z$/m);
});

test("prompt limit: claude limit without a reset time omits resets_at", async () => {
  const r = await runWithClaude(JSON.stringify({ type: "result", is_error: true, result: "Claude AI usage limit reached" }));
  assert.equal(r.calls, 1);
  assert.equal(r.ends[0]!.status, "limit");
  assert.equal("resets_at" in r.ends[0]!, false);
  assert.match(r.returned, /^prompt usage limit reached \(claude\)$/m);
});

test("prompt limit: an ordinary claude failure is still retried on the configured schedule", async () => {
  const r = await runWithClaude(JSON.stringify({ type: "result", is_error: true, result: "API Error: 500 internal server error" }));
  assert.equal(r.calls, 3, "1 attempt + 2 retries");
  assert.deepEqual(r.sleeps, [10, 20]);
  assert.deepEqual(r.ends.map((e) => e.status), [1, 1, 1]);
  assert.ok(r.ends.every((e) => !("resets_at" in e)));
});

test("prompt limit: codex 429 quota error → one attempt, PROMPT_END status limit, resets_at from retry-after", async () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-prompt-limit-codex-"));
  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "Sat, 02 Jan 2027 03:04:05 GMT" });
    res.end(JSON.stringify({ error: { message: "You exceeded your current quota", type: "insufficient_quota", code: "insufficient_quota" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const jh = join(root, "main.jh");
    writeFileSync(jh, CATCH_WORKFLOW);
    const sleeps: number[] = [];
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        ...process.env,
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_AGENT_BACKEND: "codex",
        OPENAI_API_KEY: "sk-test-limit",
        JAIPH_CODEX_API_URL: `http://127.0.0.1:${port}/v1/chat/completions`,
        JAIPH_WORKSPACE: root,
      },
      cwd: root,
      suppressLiveEvents: true,
      promptRetryDelays: [10, 20],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    assert.equal(await withSummaryEnv(runtime.getSummaryFile(), () => runtime.runMain([])), 0);
    assert.equal(requests, 1, "a usage limit is not retried");
    assert.deepEqual(sleeps, []);
    const ends = promptEnds(runtime.getRunDir());
    assert.equal(ends.length, 1);
    assert.equal(ends[0]!.status, "limit");
    assert.equal(ends[0]!.resets_at, "2027-01-02T03:04:05Z");
    assert.match(
      readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8"),
      /^prompt usage limit reached \(codex\); resets at 2027-01-02T03:04:05Z$/m,
    );
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
