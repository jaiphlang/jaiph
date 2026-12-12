import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// PROMPT_END records the token usage and cost the backend reported (`usage`,
// `cost_usd`), omits them when it reported nothing, and sums retried attempts
// on the last attempt's event.

/** Recorded `claude -p --output-format stream-json --verbose` output (trimmed ids). */
const CLAUDE_STREAM = [
  { type: "system", subtype: "init", session_id: "s1", model: "claude-sonnet-5-5", tools: [] },
  {
    type: "assistant",
    message: { id: "m1", type: "message", role: "assistant", content: [{ type: "text", text: "pong" }] },
    session_id: "s1",
  },
  {
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 2345,
    num_turns: 1,
    result: "pong",
    session_id: "s1",
    total_cost_usd: 0.0123456,
    usage: {
      input_tokens: 12,
      cache_creation_input_tokens: 340,
      cache_read_input_tokens: 15000,
      output_tokens: 5,
      server_tool_use: { web_search_requests: 0 },
      service_tier: "standard",
    },
  },
];

const CLAUDE_USAGE = { input_tokens: 12, output_tokens: 5, cache_read_tokens: 15000, cache_write_tokens: 340 };

const WORKFLOW = ['export def main() {', '  const a = prompt "ping"', "  return a", "}", ""].join("\n");

function lines(events: unknown[]): string {
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

/**
 * Fake `claude` CLI on PATH. Call N (1-based) prints `streams[N-1]` (the last
 * one for later calls) and exits with `codes[N-1]`.
 */
function writeFakeClaude(dir: string, streams: string[], codes: number[]): void {
  streams.forEach((s, i) => writeFileSync(join(dir, `stream${i + 1}.jsonl`), s));
  writeFileSync(
    join(dir, "claude"),
    [
      "#!/usr/bin/env bash",
      "cat >/dev/null 2>&1 || true",
      `n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))`,
      `echo "$n" > "${dir}/count"`,
      `f="${dir}/stream$n.jsonl"; [ -f "$f" ] || f="${dir}/stream${streams.length}.jsonl"`,
      'cat "$f"',
      `codes=(${codes.join(" ")}); exit "\${codes[$((n-1))]:-0}"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

async function runMain(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<{ status: number; ends: Array<Record<string, unknown>>; returned: string }> {
  const jh = join(root, "main.jh");
  writeFileSync(jh, WORKFLOW);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_WORKSPACE: root, ...env },
    cwd: root,
    suppressLiveEvents: true,
    promptRetryDelays: [10],
    sleep: async () => {},
  });
  // The journal path is read from process.env (see prompt-retry tests).
  const prevSummary = process.env.JAIPH_RUN_SUMMARY_FILE;
  process.env.JAIPH_RUN_SUMMARY_FILE = runtime.getSummaryFile();
  let status: number;
  try {
    status = await runtime.runMain([]);
  } finally {
    if (prevSummary === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
    else process.env.JAIPH_RUN_SUMMARY_FILE = prevSummary;
  }
  const ends = readFileSync(join(runtime.getRunDir(), "run_summary.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((e) => e.type === "PROMPT_END");
  return { status, ends, returned: readFileSync(join(runtime.getRunDir(), "return_value.txt"), "utf8") };
}

async function runWithClaude(streams: string[], codes: number[]) {
  const root = mkdtempSync(join(tmpdir(), "jaiph-prompt-usage-claude-"));
  const origPath = process.env.PATH;
  try {
    writeFakeClaude(root, streams, codes);
    // commandExists("claude") reads process.env.PATH; the child gets env.PATH.
    process.env.PATH = `${root}${delimiter}${origPath ?? ""}`;
    return await runMain(root, {
      PATH: process.env.PATH,
      HOME: root,
      CLAUDE_CONFIG_DIR: join(root, ".claude"),
      JAIPH_AGENT_BACKEND: "claude",
    });
  } finally {
    process.env.PATH = origPath;
    rmSync(root, { recursive: true, force: true });
  }
}

test("prompt usage: claude result event → PROMPT_END usage and cost_usd; answer unchanged", async () => {
  const r = await runWithClaude([lines(CLAUDE_STREAM)], [0]);
  assert.equal(r.status, 0);
  assert.equal(r.returned.trim(), "pong");
  assert.equal(r.ends.length, 1);
  assert.equal(r.ends[0]!.status, 0);
  assert.deepEqual(r.ends[0]!.usage, CLAUDE_USAGE);
  assert.equal(r.ends[0]!.cost_usd, 0.0123456);
});

test("prompt usage: claude stream without usage → PROMPT_END has no usage or cost_usd", async () => {
  const bare = CLAUDE_STREAM.map((e) =>
    e.type === "result" ? { type: "result", subtype: "success", is_error: false, result: "pong" } : e,
  );
  const r = await runWithClaude([lines(bare)], [0]);
  assert.equal(r.status, 0);
  assert.equal(r.returned.trim(), "pong");
  assert.equal(r.ends.length, 1);
  assert.equal("usage" in r.ends[0]!, false);
  assert.equal("cost_usd" in r.ends[0]!, false);
});

test("prompt usage: a retried prompt records each attempt and the last PROMPT_END carries the sum", async () => {
  const failed = lines([
    {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      result: "API Error: 500 internal server error",
      total_cost_usd: 0.002,
      usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 50 },
    },
  ]);
  const r = await runWithClaude([failed, lines(CLAUDE_STREAM)], [1, 0]);
  assert.equal(r.status, 0);
  assert.equal(r.returned.trim(), "pong");
  assert.deepEqual(r.ends.map((e) => e.status), [1, 0]);
  assert.deepEqual(r.ends[0]!.usage, { input_tokens: 100, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 50 });
  assert.equal(r.ends[0]!.cost_usd, 0.002);
  assert.deepEqual(r.ends[1]!.usage, { input_tokens: 112, output_tokens: 6, cache_read_tokens: 15000, cache_write_tokens: 390 });
  assert.equal(r.ends[1]!.cost_usd, 0.0143456);
});

async function runWithCodex(chunks: unknown[]) {
  const root = mkdtempSync(join(tmpdir(), "jaiph-prompt-usage-codex-"));
  const bodies: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const r = await runMain(root, {
      JAIPH_AGENT_BACKEND: "codex",
      OPENAI_API_KEY: "sk-test-usage",
      JAIPH_CODEX_API_URL: `http://127.0.0.1:${port}/v1/chat/completions`,
    });
    return { ...r, bodies };
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const CODEX_CHUNKS = [
  { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "po" }, finish_reason: null }] },
  { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ng" }, finish_reason: "stop" }] },
];

test("prompt usage: Chat Completions usage chunk → PROMPT_END usage, no cost_usd", async () => {
  const usageChunk = {
    id: "c1",
    object: "chat.completion.chunk",
    choices: [],
    usage: { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107, prompt_tokens_details: { cached_tokens: 64 } },
  };
  const r = await runWithCodex([...CODEX_CHUNKS, usageChunk]);
  assert.equal(r.status, 0);
  assert.equal(r.returned.trim(), "pong");
  assert.deepEqual(r.bodies[0]!.stream_options, { include_usage: true });
  assert.deepEqual(r.ends[0]!.usage, { input_tokens: 36, output_tokens: 7, cache_read_tokens: 64 });
  assert.equal("cost_usd" in r.ends[0]!, false);
});

test("prompt usage: Chat Completions stream without usage → PROMPT_END has no usage or cost_usd", async () => {
  const r = await runWithCodex(CODEX_CHUNKS);
  assert.equal(r.status, 0);
  assert.equal(r.returned.trim(), "pong");
  assert.equal("usage" in r.ends[0]!, false);
  assert.equal("cost_usd" in r.ends[0]!, false);
});
