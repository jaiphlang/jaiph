import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// A def-level `config` block resolves `${p}` / `${p.a.b}` against the def's typed
// parameters (record field paths, enums, `??` on optional values) exactly like an
// orchestration string, and an interpolated `agent.backend` that is not a known
// backend fails the def before its first step.

const AGENT = 'type Agent = { backend: "claude" | "cursor" | "codex", model: string }';

/** Fake `claude` CLI on PATH: records its argv (one arg per line) and answers "hi". */
function writeFakeClaude(dir: string): void {
  const stream = [
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
    { type: "result", subtype: "success", is_error: false, result: "hi" },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");
  writeFileSync(join(dir, "stream.jsonl"), stream + "\n");
  writeFileSync(
    join(dir, "claude"),
    ["#!/usr/bin/env bash", "cat >/dev/null 2>&1 || true", `printf '%s\\n' "$@" > "${dir}/argv"`, `cat "${dir}/stream.jsonl"`, ""].join("\n"),
    { mode: 0o755 },
  );
}

type RunOut = { status: number; argv: string[] | undefined; events: Array<Record<string, unknown>> };

async function runProgram(source: string): Promise<RunOut> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-config-refs-"));
  const origPath = process.env.PATH;
  const prevSummary = process.env.JAIPH_RUN_SUMMARY_FILE;
  try {
    writeFakeClaude(root);
    // commandExists("claude") reads process.env.PATH; the child gets env.PATH.
    process.env.PATH = `${root}${delimiter}${origPath ?? ""}`;
    const jh = join(root, "main.jh");
    writeFileSync(jh, source);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: process.env.PATH,
      HOME: root,
      CLAUDE_CONFIG_DIR: join(root, ".claude"),
      JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
      JAIPH_WORKSPACE: root,
      // The config block must pick the backend; the ambient default is a backend
      // with no binary on PATH, so a fallback would fail the prompt.
      JAIPH_AGENT_BACKEND: "codex",
    };
    delete env.JAIPH_AGENT_MODEL;
    delete env.JAIPH_AGENT_BACKEND_LOCKED;
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), { env, cwd: root, suppressLiveEvents: true });
    process.env.JAIPH_RUN_SUMMARY_FILE = runtime.getSummaryFile();
    const status = await runtime.runMain([]);
    const argvFile = join(root, "argv");
    const argv = existsSync(argvFile) ? readFileSync(argvFile, "utf8").split("\n").filter(Boolean) : undefined;
    const events = readFileSync(join(runtime.getRunDir(), "run_summary.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    return { status, argv, events };
  } finally {
    process.env.PATH = origPath;
    if (prevSummary === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
    else process.env.JAIPH_RUN_SUMMARY_FILE = prevSummary;
    rmSync(root, { recursive: true, force: true });
  }
}

/** The value following `--model` in the stub's argv, or undefined when absent. */
function modelArg(argv: string[] | undefined): string | undefined {
  if (!argv) return undefined;
  const i = argv.indexOf("--model");
  return i >= 0 ? argv[i + 1] : undefined;
}

function promptStart(events: Array<Record<string, unknown>>): Record<string, unknown> {
  const e = events.find((x) => x.type === "PROMPT_START");
  assert.ok(e, "PROMPT_START event");
  return e;
}

test("def config: ${who.backend} / ${who.model} of a record parameter reach the claude CLI", async () => {
  const r = await runProgram(
    [
      AGENT,
      "",
      "def on(who: Agent) {",
      "  config {",
      '    agent.backend = "${who.backend}"',
      '    agent.model = "${who.model}"',
      "  }",
      '  const said = prompt "say hi"',
      "  return said",
      "}",
      "",
      "export def main() {",
      '  return on({ backend: "claude", model: "opus" })',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(r.status, 0);
  assert.equal(modelArg(r.argv), "opus");
  const ps = promptStart(r.events);
  assert.equal(ps.backend, "claude");
  assert.equal(ps.model, "opus");
  assert.equal(ps.model_reason, "explicit");
});

test("def config: nested record path ${p.agent.model}", async () => {
  const r = await runProgram(
    [
      AGENT,
      "type Stage = { agent: Agent }",
      "",
      "def on(p: Stage) {",
      "  config {",
      '    agent.backend = "${p.agent.backend}"',
      '    agent.model = "${p.agent.model}"',
      "  }",
      '  return prompt "say hi"',
      "}",
      "",
      "export def main() {",
      '  return on({ agent: { backend: "claude", model: "sonnet-x" } })',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(r.status, 0);
  assert.equal(modelArg(r.argv), "sonnet-x");
  assert.equal(promptStart(r.events).model_reason, "explicit");
});

test("def config: enum parameter", async () => {
  const r = await runProgram(
    [
      'def on(backend: "claude" | "cursor", model: "opus" | "haiku") {',
      "  config {",
      '    agent.backend = "${backend}"',
      '    agent.model = "${model}"',
      "  }",
      '  return prompt "say hi"',
      "}",
      "",
      "export def main() {",
      '  return on("claude", "haiku")',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(r.status, 0);
  assert.equal(modelArg(r.argv), "haiku");
});

test("def config: optional field with ?? takes the field when present, the default when absent", async () => {
  const program = (arg: string): string =>
    [
      "type Pick = { model: string? }",
      "",
      "def on(who: Pick) {",
      "  config {",
      '    agent.backend = "claude"',
      '    agent.model = "${who.model ?? "fallback-model"}"',
      "  }",
      '  return prompt "say hi"',
      "}",
      "",
      "export def main() {",
      `  return on(${arg})`,
      "}",
      "",
    ].join("\n");
  const present = await runProgram(program('{ model: "opus" }'));
  assert.equal(present.status, 0);
  assert.equal(modelArg(present.argv), "opus");
  const absent = await runProgram(program("{}"));
  assert.equal(absent.status, 0);
  assert.equal(modelArg(absent.argv), "fallback-model");
});

test("def config: a backend that resolves to an unknown name fails the def before its first step", async () => {
  const r = await runProgram(
    [
      "type Agent = { backend: string }",
      "",
      "def on(who: Agent) {",
      "  config {",
      '    agent.backend = "${who.backend}"',
      "  }",
      '  log "first step"',
      '  return prompt "say hi"',
      "}",
      "",
      "export def main() {",
      '  return on({ backend: "gpt" })',
      "}",
      "",
    ].join("\n"),
  );
  assert.notEqual(r.status, 0);
  assert.equal(r.argv, undefined, "the prompt never ran");
  assert.equal(r.events.some((e) => e.type === "LOG"), false, "the def's first step never ran");
  const end = r.events.find((e) => e.type === "STEP_END" && e.name === "on");
  assert.ok(end, "STEP_END for on");
  assert.equal(end.status, 1);
  assert.equal(end.err_content, 'agent.backend resolved to "gpt"; expected "claude", "cursor", or "codex"');
});
