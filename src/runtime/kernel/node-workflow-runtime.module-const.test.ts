import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of module-level record / array literal consts
// (`const roster: [Tier] = [ … ]`). The value is built once per run, before the
// entry def, with no run-tree step; every def of the module (and its parameter
// defaults) reads it as a record / array binding.

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-modconst-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** Run `main`; return status, the return value, and the run tree's `kind__name` steps in order. */
async function runProgram(
  root: string,
  source: string,
  files: Record<string, string> = {},
): Promise<{ status: number; returned: string; steps: string[] }> {
  for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
  const jh = join(root, "m.jh");
  writeFileSync(jh, source);
  const { scriptsDir } = buildScripts(jh, root);
  const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
    env: { ...process.env, JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"), JAIPH_SCRIPTS: scriptsDir, JAIPH_WORKSPACE: root },
    cwd: root,
    suppressLiveEvents: true,
  });
  const status = await runtime.runMain([]);
  const runDir = runtime.getRunDir();
  let returned = "";
  try {
    returned = status === 0 ? readFileSync(join(runDir, "return_value.txt"), "utf8") : "";
  } catch { /* no return */ }
  // One `NNNNNN-<kind>__<name>.out` artifact per run-tree step, in step order.
  const steps = readdirSync(runDir)
    .filter((f) => /^\d{6}-.*\.out$/.test(f))
    .sort()
    .map((f) => f.replace(/^\d{6}-/, "").replace(/\.out$/, ""));
  return { status, returned, steps };
}

const ROSTER = [
  'type Agent = { backend: "claude" | "cursor", model: string }',
  'type Tier = { name: "deep" | "quick", agents: [Agent] }',
  "const roster: [Tier] = [",
  '  { name: "deep", agents: [{ backend: "claude", model: "opus" }] },',
  '  { name: "quick", agents: [{ backend: "cursor", model: "sonnet" }] },',
  "]",
];

test("field access, indexing, .length, .join, for, comprehension and ${…} read the module const", async () => {
  await withTempDir(async (root) => {
    const src = [
      ...ROSTER,
      'const limits = [3, 5]',
      "export def main() {",
      '  const names = [t.name for t in roster]',
      "  for t in roster {",
      '    log "${t.agents[0].model ?? "-"}"',
      "  }",
      '  return "${roster.length}|${names.join(",")}|${roster[1].agents[0].backend ?? "claude"}|${limits}|${roster}"',
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0);
    assert.equal(
      r.returned,
      '2|deep,quick|cursor|[3,5]|' +
        '[{"name":"deep","agents":[{"backend":"claude","model":"opus"}]},{"name":"quick","agents":[{"backend":"cursor","model":"sonnet"}]}]',
    );
  });
});

test("a typed call argument, a parameter default and a ?? default take the module const", async () => {
  await withTempDir(async (root) => {
    const src = [
      ...ROSTER,
      "def pick(tiers: [Tier] = roster): string {",
      '  return tiers[0].agents[0].model ?? "none"',
      "}",
      "def last(tiers: [Tier]): string {",
      '  return tiers[1].name ?? "deep"',
      "}",
      "def orRoster(tiers: [Tier]?): string {",
      "  const ts = tiers ?? roster",
      '  return "n=${ts.length}"',
      "}",
      "export def main() {",
      "  const a = pick()",
      "  const b = last(roster)",
      "  const c = orRoster()",
      '  return "${a} ${b} ${c}"',
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0);
    assert.equal(r.returned, "opus quick n=2");
  });
});

test("using the const in two defs adds no run-tree steps (built once, not per use)", async () => {
  await withTempDir(async (root) => {
    const src = [
      ...ROSTER,
      "def one(): string {",
      '  return roster[0].name ?? "deep"',
      "}",
      "def two(): string {",
      '  return "n=${roster.length}"',
      "}",
      "export def main() {",
      "  const a = one()",
      "  const b = two()",
      '  return "${a} ${b}"',
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0);
    assert.equal(r.returned, "deep n=2");
    assert.deepEqual(r.steps, ["def__main", "def__one", "def__two"]);
  });
});

test("a literal may reference earlier module consts; a callee in another module reads its own", async () => {
  await withTempDir(async (root) => {
    const lib = [
      'const tag = "lib"',
      'const items = [{ tag: tag, n: 1 }, { tag: "${tag}-2", n: 2 }]',
      "export def describe(): string {",
      '  return "items=${items}"',
      "}",
      "",
    ].join("\n");
    const src = [
      'import "./lib.jh" as lib',
      "export def main() {",
      "  const d = lib.describe()",
      "  return d",
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src, { "lib.jh": lib });
    assert.equal(r.status, 0);
    assert.equal(r.returned, 'items=[{"tag":"lib","n":1},{"tag":"lib-2","n":2}]');
  });
});

test("a parameter named like a module const shadows it", async () => {
  await withTempDir(async (root) => {
    const src = [
      "const cfg = { owner: \"module\" }",
      "def show(cfg: string): string {",
      '  return "${cfg}"',
      "}",
      "export def main() {",
      '  return show("param")',
      "}",
      "",
    ].join("\n");
    const r = await runProgram(root, src);
    assert.equal(r.status, 0);
    assert.equal(r.returned, "param");
  });
});
