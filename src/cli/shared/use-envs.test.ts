// Pre-flight for `use` clauses: every requested key in the import graph must be
// granted with `--env KEY[=VALUE]` before `jaiph run` / `serve` / `mcp`
// spawns anything. Extra --env keys nothing `use`s are allowed; a graph with
// no `use` requires no --env at all.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadModuleGraph } from "../../transpiler";
import { planUseEnvs } from "./use-envs";

// Runs from dist/src/cli/shared — four levels below the repo root.
const repoRoot = resolve(__dirname, "../../../..");

test("use-envs.ts source contains no NUL bytes (git must treat it as text)", () => {
  // The dedupe key once used raw \x00 separators, which made git classify the
  // whole file as binary. Printable separators only.
  const source = readFileSync(join(repoRoot, "src", "cli", "shared", "use-envs.ts"), "utf8");
  assert.ok(!source.includes("\x00"), "use-envs.ts must not contain NUL bytes");
});

function writeFlow(root: string, name: string, lines: string[]): string {
  const path = join(root, name);
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

test("planUseEnvs: an ungranted use key is E_ENV_MISSING naming the script and the flag", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-"));
  try {
    const entry = writeFlow(root, "flow.jh", [
      "script gh env { GITHUB_TOKEN } = 'gh pr list'",
      "export def main() {",
      "  gh()",
      "}",
    ]);
    const plan = planUseEnvs(loadModuleGraph(entry, root), new Set());
    assert.equal(plan.errors.length, 1);
    assert.match(plan.errors[0], /E_ENV_MISSING/);
    assert.match(plan.errors[0], /script gh .*uses GITHUB_TOKEN/);
    assert.match(plan.errors[0], /--env GITHUB_TOKEN/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planUseEnvs: a granted key passes; extra --env keys are allowed", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-ok-"));
  try {
    const entry = writeFlow(root, "flow.jh", [
      "script gh env { GITHUB_TOKEN } = 'gh pr list'",
      "export def main() {",
      "  gh()",
      "}",
    ]);
    const plan = planUseEnvs(loadModuleGraph(entry, root), new Set(["GITHUB_TOKEN", "UNUSED_EXTRA"]));
    assert.deepEqual(plan.errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planUseEnvs: a graph with no use requires no --env", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-none-"));
  try {
    const entry = writeFlow(root, "flow.jh", [
      "script show = 'echo x'",
      "export def main() {",
      "  show()",
      "}",
    ]);
    const plan = planUseEnvs(loadModuleGraph(entry, root), new Set());
    assert.deepEqual(plan.errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planUseEnvs: use keys are collected across the whole import graph, incl. import script", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-graph-"));
  try {
    writeFileSync(join(root, "gh.sh"), "#!/usr/bin/env bash\necho x\n");
    writeFlow(root, "lib.jh", [
      "export script publish env { NPM_TOKEN } = 'npm publish'",
      "export def pub() {",
      "  publish()",
      "}",
    ]);
    const entry = writeFlow(root, "flow.jh", [
      'import "lib.jh" as lib',
      'import script "./gh.sh" as gh env { GITHUB_TOKEN }',
      "export def main() {",
      "  gh()",
      "  lib.pub()",
      "}",
    ]);
    const plan = planUseEnvs(loadModuleGraph(entry, root), new Set(["GITHUB_TOKEN"]));
    assert.equal(plan.errors.length, 1, "the imported module's use key is still required");
    assert.match(plan.errors[0], /script publish .*uses NPM_TOKEN/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planUseEnvs: an ungranted use key on a named prompt is E_ENV_MISSING", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-prompt-"));
  try {
    const entry = writeFlow(root, "flow.jh", [
      'prompt analyze(log) env { GITHUB_TOKEN } = "Look at ${log}"',
      "export def main() {",
      '  const l = "x"',
      "  prompt analyze(l)",
      "}",
    ]);
    const plan = planUseEnvs(loadModuleGraph(entry, root), new Set());
    assert.equal(plan.errors.length, 1);
    assert.match(plan.errors[0], /E_ENV_MISSING/);
    assert.match(plan.errors[0], /prompt analyze .*uses GITHUB_TOKEN/);
    assert.match(plan.errors[0], /--env GITHUB_TOKEN/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planUseEnvs: a granted named-prompt use key passes", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-prompt-ok-"));
  try {
    const entry = writeFlow(root, "flow.jh", [
      'prompt analyze(log) env { GITHUB_TOKEN } = "Look at ${log}"',
      "export def main() {",
      '  const l = "x"',
      "  prompt analyze(l)",
      "}",
    ]);
    const plan = planUseEnvs(loadModuleGraph(entry, root), new Set(["GITHUB_TOKEN"]));
    assert.deepEqual(plan.errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planUseEnvs: env { } requests a bare key, host.KEY, and ${host.KEY}; dropping any one is E_ENV_MISSING naming it", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-use-envs-env-"));
  try {
    const entry = writeFlow(root, "flow.jh", [
      'const db = { host: "localhost" }',
      "script s env {",
      "  GITHUB_TOKEN",
      "  DATABASE_URL: host.DB_URL",
      '  URL: "https://${host.USER}@${db.host}"',
      "  PGHOST: db.host",
      "} = 'echo x'",
      "export def main() {",
      '  prompt p(t) env { ANTHROPIC_API_KEY: "${host.KEY_WORK}" } = "${t}"',
      "  s()",
      "}",
    ]);
    const graph = loadModuleGraph(entry, root);
    const all = ["GITHUB_TOKEN", "DB_URL", "USER", "KEY_WORK"];
    assert.deepEqual(planUseEnvs(graph, new Set(all)).errors, [], "the const path db.host needs no grant");
    for (const dropped of all) {
      const errors = planUseEnvs(graph, new Set(all.filter((k) => k !== dropped))).errors;
      assert.equal(errors.length, 1, dropped);
      assert.match(errors[0]!, new RegExp(`^E_ENV_MISSING (script s|prompt p) .*uses ${dropped} but it was not granted; pass --env ${dropped}`));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
