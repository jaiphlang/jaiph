import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Guards docs/agent-analyzability.md's CI-enforced import-graph invariant:
// `npm run arch:check` (dependency-cruiser) must keep src/ an acyclic layered
// DAG. These tests fail if the script/config/baseline are removed and if the
// committed rules stop catching new cycles or upward layer imports.

// Compiled test lives at dist/src/, so repo root is two levels up.
const repoRoot = resolve(__dirname, "../..");
const configPath = join(repoRoot, ".dependency-cruiser.cjs");
const baselinePath = join(repoRoot, ".dependency-cruiser-known-violations.json");
// The package `exports` map blocks Node resolution of the bin subpath, so use
// its committed node_modules path (npm ci installs it here on the test jobs).
const depcruiseBin = join(
  repoRoot,
  "node_modules/dependency-cruiser/bin/dependency-cruise.mjs",
);

// Run dependency-cruiser directly (same binary `arch:check` shells out to) so
// the test does not depend on npm being on PATH. Returns {status, output}.
function depcruise(
  cwd: string,
  args: string[],
): { status: number; output: string } {
  try {
    const output = execFileSync(
      process.execPath,
      [depcruiseBin, ...args],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return { status: 0, output };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: typeof e.status === "number" ? e.status : 1,
      output: `${e.stdout ?? ""}${e.stderr ?? ""}`,
    };
  }
}

// Build a throwaway repo whose file paths match the config's `^src/...` layer
// regexes, so the committed rules apply exactly as they do on the real tree.
function makeFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "jaiph-arch-check-"));
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "CommonJS", moduleResolution: "Node" },
      include: ["src/**/*.ts"],
    }),
  );
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

describe("arch:check dependency-cruiser guard", () => {
  it("AC1: config, baseline, and arch:check script exist and pass on the committed tree", () => {
    assert.ok(existsSync(configPath), ".dependency-cruiser.cjs must exist");
    assert.ok(
      existsSync(baselinePath),
      ".dependency-cruiser-known-violations.json baseline must exist",
    );

    const pkg = JSON.parse(
      readFileSync(join(repoRoot, "package.json"), "utf8"),
    );
    assert.equal(
      pkg.scripts["arch:check"],
      "depcruise src --config .dependency-cruiser.cjs --ignore-known",
      "package.json must wire arch:check to depcruise with the committed baseline",
    );

    const { status } = depcruise(repoRoot, [
      "src",
      "--config",
      configPath,
      "--ignore-known",
    ]);
    assert.equal(status, 0, "arch:check must exit 0 on the committed tree");
  });

  it("AC2: a synthetic circular import fails the committed config", () => {
    const root = makeFixture({
      "src/parse/a.ts": 'import { b } from "./b";\nexport const a = b + 1;\n',
      "src/parse/b.ts": 'import { a } from "./a";\nexport const b = a + 1;\n',
    });
    try {
      const { status, output } = depcruise(root, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a cycle must fail arch:check");
      assert.match(output, /no-circular/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // Cycle lived only in the temp fixture, never in src/.
    assert.ok(!existsSync(root));
  });

  it("AC3: an upward layer import (src/parse -> src/cli) is an error", () => {
    const root = makeFixture({
      "src/parse/a.ts": 'import { b } from "../cli/b";\nexport const a = b;\n',
      "src/cli/b.ts": "export const b = 1;\n",
    });
    try {
      const { status, output } = depcruise(root, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "an upward parse->cli import must fail");
      assert.match(output, /layer1-parse-format-no-upward/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("AC4: ci.yml runs npm run arch:check on the unit-test job", () => {
    const ci = readFileSync(
      join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    assert.match(ci, /npm run arch:check/);
  });

  it("AC5: a deep import into parse from outside the package is an error; the public entry passes", () => {
    // Failing case: an outsider (transpile) reaches into a parse internal.
    const bad = makeFixture({
      "src/transpile/x.ts":
        'import { y } from "../parse/internal";\nexport const x = y;\n',
      "src/parse/internal.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a deep import into parse must fail");
      assert.match(output, /no-deep-imports-into-parse/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: the same outsider goes through the public entry instead.
    const good = makeFixture({
      "src/transpile/x.ts":
        'import { y } from "../parser";\nexport const x = y;\n',
      "src/parser.ts": 'export { y } from "./parse/internal";\n',
      "src/parse/internal.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(
        status,
        0,
        "importing only the parse public entry must pass",
      );
      assert.doesNotMatch(output, /no-deep-imports-into-parse/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });

  it("AC6: no production file outside the parse package deep-imports src/parse/** except the committed baseline", () => {
    // Baseline is authoritative for the deep imports we knowingly tolerate.
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
    }>;
    const baselined = new Set(
      baseline
        .filter((v) => v.rule.name === "no-deep-imports-into-parse")
        .map((v) => v.from),
    );

    const srcDir = join(repoRoot, "src");
    const files: string[] = [];
    // A sibling test (eslint-caps.test.ts) creates and removes throwaway
    // `src/eslint-caps-fixture-*` dirs while this walk runs. Use Dirent entries
    // (no per-path statSync) and tolerate a dir vanishing mid-walk so the two
    // concurrent test files don't race to an ENOENT.
    const walk = (dir: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.name.startsWith("eslint-caps-fixture-")) continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (abs.endsWith(".ts")) {
          files.push(abs);
        }
      }
    };
    walk(srcDir);

    const deepImport = /from\s+["'](?:\.\.?\/)+parse\/[^"']+["']/;
    const offenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      // Scope: production files OUTSIDE the parse package (parser.ts is the entry).
      if (rel.startsWith("src/parse/")) continue;
      if (rel === "src/parser.ts") continue;
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      if (deepImport.test(readFileSync(abs, "utf8")) && !baselined.has(rel)) {
        offenders.push(rel);
      }
    }

    // Report the tolerated count so a growing baseline is visible in test output.
    console.log(
      `parse deep-import baseline: ${baselined.size} tolerated (${[...baselined].join(", ")})`,
    );
    assert.deepEqual(
      offenders,
      [],
      `these production files deep-import parse but are not baselined: ${offenders.join(", ")}`,
    );
  });

  it("AC7: the parse public entry (src/parser.ts) uses no `export *` barrel", () => {
    const entry = readFileSync(join(repoRoot, "src/parser.ts"), "utf8");
    assert.doesNotMatch(
      entry,
      /export\s+\*\s+from/,
      "src/parser.ts must re-export a curated API, never `export * from` a private file",
    );
  });

  it("AC8: docs/agent-analyzability.md parse row names src/parser.ts as the public entry", () => {
    const doc = readFileSync(
      join(repoRoot, "docs/agent-analyzability.md"),
      "utf8",
    );
    const parseRow = doc
      .split("\n")
      .find((l) => /^\|\s*Parse\s*\|/.test(l));
    assert.ok(parseRow, "the deep-modules table must have a Parse row");
    assert.match(
      parseRow as string,
      /`src\/parser\.ts`/,
      "the Parse row must name src/parser.ts as the public entry",
    );
  });

  it("AC9: a deep import into transpile from outside the package is an error; only the public entry passes", () => {
    // Failing case: an outsider (cli) reaches into a transpile validator internal.
    const bad = makeFixture({
      "src/cli/x.ts":
        'import { y } from "../transpile/validate-internal";\nexport const x = y;\n',
      "src/transpile/validate-internal.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a deep import into transpile must fail");
      assert.match(output, /no-deep-imports-into-transpile/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: the same outsider goes through the public entry instead.
    const good = makeFixture({
      "src/cli/x.ts":
        'import { y } from "../transpiler";\nexport const x = y;\n',
      "src/transpiler.ts": 'export { y } from "./transpile/validate-internal";\n',
      "src/transpile/validate-internal.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(
        status,
        0,
        "importing only the transpile public entry must pass",
      );
      assert.doesNotMatch(output, /no-deep-imports-into-transpile/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }

    // Collapsed entry: module-graph.ts is no longer a second public door. A
    // runtime deep import of it must now fail; runtime reaches the module-graph
    // API only through src/transpiler.ts (which re-exports it).
    const graph = makeFixture({
      "src/runtime/x.ts":
        'import { y } from "../transpile/module-graph";\nexport const x = y;\n',
      "src/transpile/module-graph.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(graph, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(
        status,
        0,
        "a runtime deep import of module-graph.ts must now fail",
      );
      // Both the deep-import rule and the layer-3 rule guard this edge.
      assert.match(
        output,
        /no-deep-imports-into-transpile|layer3-runtime-only-transpile-public-graph/,
      );
    } finally {
      rmSync(graph, { recursive: true, force: true });
    }
  });

  it("AC10: no production file outside the transpile package deep-imports src/transpile/** (single entry src/transpiler.ts, except the committed baseline)", () => {
    // Baseline is authoritative for the deep imports we knowingly tolerate.
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
    }>;
    const baselined = new Set(
      baseline
        .filter((v) => v.rule.name === "no-deep-imports-into-transpile")
        .map((v) => v.from),
    );

    const srcDir = join(repoRoot, "src");
    const files: string[] = [];
    // A sibling test (eslint-caps.test.ts) creates and removes throwaway
    // `src/eslint-caps-fixture-*` dirs while this walk runs. Use Dirent entries
    // (no per-path statSync) and tolerate a dir vanishing mid-walk so the two
    // concurrent test files don't race to an ENOENT.
    const walk = (dir: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.name.startsWith("eslint-caps-fixture-")) continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (abs.endsWith(".ts")) {
          files.push(abs);
        }
      }
    };
    walk(srcDir);

    // Any deep import into src/transpile/** — the sole public entry is the
    // sibling src/transpiler.ts, so nothing under transpile/ is importable.
    const deepImport = /from\s+["'](?:\.\.?\/)+transpile\/[^"']+["']/;
    const offenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      // Scope: production files OUTSIDE transpile (transpiler.ts is the entry).
      if (rel.startsWith("src/transpile/")) continue;
      if (rel === "src/transpiler.ts") continue;
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      if (deepImport.test(readFileSync(abs, "utf8")) && !baselined.has(rel)) {
        offenders.push(rel);
      }
    }

    // Report the tolerated count so a growing baseline is visible in test output.
    console.log(
      `transpile deep-import baseline: ${baselined.size} tolerated (${[...baselined].join(", ")})`,
    );
    assert.deepEqual(
      offenders,
      [],
      `these production files deep-import transpile but are not baselined: ${offenders.join(", ")}`,
    );
  });

  it("AC11: the transpile public entry (src/transpiler.ts) uses no `export *` barrel", () => {
    const entry = readFileSync(join(repoRoot, "src/transpiler.ts"), "utf8");
    assert.doesNotMatch(
      entry,
      /export\s+\*\s+from/,
      "src/transpiler.ts must re-export a curated API, never `export * from` a private file",
    );
  });

  it("AC12: docs/agent-analyzability.md transpile row names src/transpiler.ts as the public entry", () => {
    const doc = readFileSync(
      join(repoRoot, "docs/agent-analyzability.md"),
      "utf8",
    );
    const transpileRow = doc
      .split("\n")
      .find((l) => /^\|\s*Transpile\s*\|/.test(l));
    assert.ok(transpileRow, "the deep-modules table must have a Transpile row");
    assert.match(
      transpileRow as string,
      /`src\/transpiler\.ts`/,
      "the Transpile row must name src/transpiler.ts as the public entry",
    );
  });

  it("AC13: a runtime->cli import is an error; runtime importing a lower layer passes", () => {
    // Failing case: a runtime file reaches up into a CLI module (layer inversion).
    const bad = makeFixture({
      "src/runtime/x.ts":
        'import { y } from "../cli/commands/format-params";\nexport const x = y;\n',
      "src/cli/commands/format-params.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a runtime->cli import must fail");
      assert.match(output, /layer3-runtime-no-cli/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: runtime importing a shared leaf (layer 0) is downward, allowed.
    const good = makeFixture({
      "src/runtime/x.ts": 'import { y } from "../types";\nexport const x = y;\n',
      "src/types.ts": "export const y = 1;\n",
    });
    try {
      const { status } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(status, 0, "runtime importing layer 0 must pass");
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });

  it("AC14: no production file under src/runtime/ imports a path under src/cli/", () => {
    const srcDir = join(repoRoot, "src");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name);
        if (statSync(abs).isDirectory()) {
          walk(abs);
        } else if (abs.endsWith(".ts")) {
          files.push(abs);
        }
      }
    };
    walk(join(srcDir, "runtime"));

    // Any import that resolves under src/cli/ from a runtime production file is
    // a layer inversion (runtime is layer 3, cli is layer 4). Tests are out of
    // scope: cross-layer integration tests are tracked by the depcruiser baseline.
    const cliImport = /from\s+["'](?:\.\.\/)+cli\/[^"']+["']/;
    const offenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      if (cliImport.test(readFileSync(abs, "utf8"))) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `these runtime production files import src/cli/**: ${offenders.join(", ")}`,
    );
  });

  it("AC15: a deep import into runtime from outside the package is an error; the public entry passes", () => {
    // Failing case: an outsider (cli) reaches into a runtime kernel internal.
    const bad = makeFixture({
      "src/cli/x.ts":
        'import { y } from "../runtime/kernel/emit";\nexport const x = y;\n',
      "src/runtime/kernel/emit.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a deep import into runtime must fail");
      assert.match(output, /no-deep-imports-into-runtime/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: the same outsider goes through the public entry instead.
    const good = makeFixture({
      "src/cli/x.ts": 'import { y } from "../runtime";\nexport const x = y;\n',
      "src/runtime/index.ts": 'export { y } from "./kernel/emit";\n',
      "src/runtime/kernel/emit.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(status, 0, "importing only the runtime public entry must pass");
      assert.doesNotMatch(output, /no-deep-imports-into-runtime/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });

  it("AC16: no production file outside the runtime package deep-imports src/runtime/** except the committed baseline", () => {
    // Baseline is authoritative for the deep imports we knowingly tolerate.
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
    }>;
    const baselined = new Set(
      baseline
        .filter((v) => v.rule.name === "no-deep-imports-into-runtime")
        .map((v) => v.from),
    );

    const srcDir = join(repoRoot, "src");
    const files: string[] = [];
    // A sibling test (eslint-caps.test.ts) creates and removes throwaway
    // `src/eslint-caps-fixture-*` dirs while this walk runs. Use Dirent entries
    // (no per-path statSync) and tolerate a dir vanishing mid-walk so the two
    // concurrent test files don't race to an ENOENT.
    const walk = (dir: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.name.startsWith("eslint-caps-fixture-")) continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (abs.endsWith(".ts")) {
          files.push(abs);
        }
      }
    };
    walk(srcDir);

    // Deep import into runtime: a `runtime/<path>` target. The public entry is
    // imported as `../runtime` (no trailing slash), so it never matches here.
    const deepImport = /from\s+["'](?:\.\.?\/)+runtime\/[^"']+["']/;
    const offenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      // Scope: production files OUTSIDE runtime (index.ts is the entry).
      if (rel.startsWith("src/runtime/")) continue;
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      let source;
      try {
        source = readFileSync(abs, "utf8");
      } catch (e) {
        // A throwaway fixture file collected during the walk may already be gone.
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw e;
      }
      if (deepImport.test(source) && !baselined.has(rel)) {
        offenders.push(rel);
      }
    }

    // Report the tolerated count so a growing baseline is visible in test output.
    console.log(
      `runtime deep-import baseline: ${baselined.size} tolerated (${[...baselined].join(", ")})`,
    );
    assert.deepEqual(
      offenders,
      [],
      `these production files deep-import runtime but are not baselined: ${offenders.join(", ")}`,
    );
  });

  it("AC17: no runtime->cli edge is merely baselined (the inversion is fixed, not tracked)", () => {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
      to: string;
    }>;
    const runtimeToCli = baseline.filter(
      (v) => v.rule.name === "layer3-runtime-no-cli",
    );
    assert.deepEqual(
      runtimeToCli,
      [],
      `runtime->cli edges must be fixed, not baselined: ${runtimeToCli
        .map((v) => `${v.from} -> ${v.to}`)
        .join(", ")}`,
    );
  });

  it("AC18: the runtime public entry (src/runtime/index.ts) uses no `export *` barrel", () => {
    const entry = readFileSync(join(repoRoot, "src/runtime/index.ts"), "utf8");
    assert.doesNotMatch(
      entry,
      /export\s+\*\s+from/,
      "src/runtime/index.ts must re-export a curated API, never `export * from` a private file",
    );
  });

  it("AC19: docs/agent-analyzability.md runtime row names src/runtime/index.ts as the public entry", () => {
    const doc = readFileSync(
      join(repoRoot, "docs/agent-analyzability.md"),
      "utf8",
    );
    const runtimeRow = doc
      .split("\n")
      .find((l) => /^\|\s*Runtime\s*\|/.test(l));
    assert.ok(runtimeRow, "the deep-modules table must have a Runtime row");
    assert.match(
      runtimeRow as string,
      /`src\/runtime\/index\.ts`/,
      "the Runtime row must name src/runtime/index.ts as the public entry",
    );
  });

  it("AC20: a deep import into format from outside the package is an error; the public entry passes", () => {
    // Failing case: an outsider (cli) reaches into a format internal (emit.ts).
    const bad = makeFixture({
      "src/cli/x.ts":
        'import { y } from "../format/emit";\nexport const x = y;\n',
      "src/format/emit.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a deep import into format must fail");
      assert.match(output, /no-deep-imports-into-format/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: the same outsider goes through the public entry instead.
    const good = makeFixture({
      "src/cli/x.ts": 'import { y } from "../format";\nexport const x = y;\n',
      "src/format/index.ts": 'export { y } from "./emit";\n',
      "src/format/emit.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(status, 0, "importing only the format public entry must pass");
      assert.doesNotMatch(output, /no-deep-imports-into-format/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });

  it("AC21: no production file outside the format package deep-imports src/format/**, and format sources import no upward layer", () => {
    const srcDir = join(repoRoot, "src");
    const files: string[] = [];
    // A sibling test (eslint-caps.test.ts) creates and removes throwaway
    // `src/eslint-caps-fixture-*` dirs while this walk runs. Use Dirent entries
    // (no per-path statSync) and tolerate a dir vanishing mid-walk so the two
    // concurrent test files don't race to an ENOENT.
    const walk = (dir: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.name.startsWith("eslint-caps-fixture-")) continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (abs.endsWith(".ts")) {
          files.push(abs);
        }
      }
    };
    walk(srcDir);

    // Deep import into format: a `format/<path>` target. The public entry is
    // imported as `../format` (no trailing slash), so it never matches here.
    const deepImport = /from\s+["'](?:\.\.?\/)+format\/[^"']+["']/;
    const offenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      // Scope: production files OUTSIDE format (index.ts is the entry).
      if (rel.startsWith("src/format/")) continue;
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      if (deepImport.test(readFileSync(abs, "utf8"))) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `these production files deep-import format: ${offenders.join(", ")}`,
    );

    // Format is layer 1: its production sources must not import cli, runtime,
    // or transpile (upward layers). Guards the "format -> parse/types only" rule.
    const upward = /from\s+["'](?:\.\.\/)+(cli|runtime|transpile|transpiler)[/"']/;
    const upwardOffenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      if (!rel.startsWith("src/format/")) continue;
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      if (upward.test(readFileSync(abs, "utf8"))) upwardOffenders.push(rel);
    }
    assert.deepEqual(
      upwardOffenders,
      [],
      `these format sources import an upward layer (cli/runtime/transpile): ${upwardOffenders.join(", ")}`,
    );
  });

  it("AC22: the format public entry (src/format/index.ts) exists and uses no `export *` barrel", () => {
    const entryPath = join(repoRoot, "src/format/index.ts");
    assert.ok(existsSync(entryPath), "src/format/index.ts must exist");
    const entry = readFileSync(entryPath, "utf8");
    assert.doesNotMatch(
      entry,
      /export\s+\*\s+from/,
      "src/format/index.ts must re-export a curated API, never `export * from` a private file",
    );
  });

  it("AC23: docs/agent-analyzability.md format row names src/format/index.ts as the public entry", () => {
    const doc = readFileSync(
      join(repoRoot, "docs/agent-analyzability.md"),
      "utf8",
    );
    const formatRow = doc
      .split("\n")
      .find((l) => /^\|\s*Format\s*\|/.test(l));
    assert.ok(formatRow, "the deep-modules table must have a Format row");
    assert.match(
      formatRow as string,
      /`src\/format\/index\.ts`/,
      "the Format row must name src/format/index.ts as the public entry",
    );
  });

  it("AC24: a peer-slice private import (serve -> mcp) is an error; commands -> a slice, same-slice, and slice -> shared pass", () => {
    // Failing case: a peer slice (serve) reaches into another peer's (mcp)
    // private tree. Peer coupling is the analyzability problem the rule targets.
    const bad = makeFixture({
      "src/cli/serve/x.ts":
        'import { y } from "../mcp/server";\nexport const x = y;\n',
      "src/cli/mcp/server.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a peer-slice private import must fail");
      assert.match(output, /no-cross-cli-slice-imports/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: `commands` is the composition root, so it may import another
    // slice's private tree to wire it up. This must NOT fail the rule.
    const root = makeFixture({
      "src/cli/commands/x.ts":
        'import { y } from "../run/lifecycle";\nexport const x = y;\n',
      "src/cli/run/lifecycle.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(root, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(
        status,
        0,
        "commands -> another slice (composition root) must pass",
      );
      assert.doesNotMatch(output, /no-cross-cli-slice-imports/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // Passing case: same-slice imports and imports of src/cli/shared/** stay allowed.
    const good = makeFixture({
      "src/cli/serve/x.ts":
        'import { y } from "./sibling";\nimport { s } from "../shared/util";\nexport const x = y + s;\n',
      "src/cli/serve/sibling.ts": "export const y = 1;\n",
      "src/cli/shared/util.ts": "export const s = 2;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(
        status,
        0,
        "same-slice and slice -> shared imports must pass",
      );
      assert.doesNotMatch(output, /no-cross-cli-slice-imports/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });

  it("AC25: no production file cross-imports another CLI slice's private tree except the committed baseline", () => {
    // Baseline is authoritative for the cross-slice edges we knowingly tolerate.
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
    }>;
    const baselined = new Set(
      baseline
        .filter((v) => v.rule.name === "no-cross-cli-slice-imports")
        .map((v) => v.from),
    );

    const slices = ["commands", "run", "serve", "mcp", "exec", "telemetry"];
    // `commands` is the composition root: it wires the peer slices together, so
    // it may import any of them. Only peer slices are barred from importing each
    // other (matches CLI_PEER_SLICE in .dependency-cruiser.cjs).
    const peerSlices = slices.filter((s) => s !== "commands");
    const srcDir = join(repoRoot, "src");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name);
        if (statSync(abs).isDirectory()) {
          walk(abs);
        } else if (abs.endsWith(".ts")) {
          files.push(abs);
        }
      }
    };
    walk(join(srcDir, "cli"));

    // A cross-slice import from a file in peer slice X is `from "../<Y>/..."`
    // with Y a different slice. Imports of ../shared/** or ./same-slice are
    // allowed; imports from `commands` (the composition root) are always allowed.
    const offenders: string[] = [];
    for (const abs of files) {
      const rel = abs.slice(repoRoot.length + 1);
      if (rel.endsWith(".test.ts") || rel.endsWith(".acceptance.test.ts")) {
        continue;
      }
      const fromSlice = rel.match(/^src\/cli\/([^/]+)\//)?.[1];
      if (!fromSlice || !peerSlices.includes(fromSlice)) continue;
      const text = readFileSync(abs, "utf8");
      const crossSlice = new RegExp(
        `from\\s+["']\\.\\.\\/(${slices.filter((s) => s !== fromSlice).join("|")})\\/[^"']+["']`,
      );
      if (crossSlice.test(text) && !baselined.has(rel)) offenders.push(rel);
    }

    // Report the tolerated count so a growing baseline is visible in test output.
    console.log(
      `cross-CLI-slice baseline: ${baselined.size} tolerated (${[...baselined].join(", ")})`,
    );
    assert.deepEqual(
      offenders,
      [],
      `these production files cross-import another CLI slice but are not baselined: ${offenders.join(", ")}`,
    );
  });

  it("AC26: the three former cycles are gone from src/ and no no-circular edge is baselined", () => {
    // Run the committed config on the real tree WITHOUT the baseline, so every
    // real cycle surfaces (the `--ignore-known` CI script would hide them). The
    // three former pairs — serve handler<->run-store, telemetry otlp<->sentry,
    // parse steps<->workflow-brace — must produce zero `no-circular` violations.
    const { output } = depcruise(repoRoot, [
      "src",
      "--config",
      configPath,
      "--output-type",
      "err",
    ]);
    assert.doesNotMatch(
      output,
      /no-circular/,
      `a circular dependency is present in src/:\n${output}`,
    );

    // The remediation removes the entries, not just the runtime edges: a cycle
    // must never be merely tracked in the baseline again.
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
      to: string;
    }>;
    const cycles = baseline.filter((v) => v.rule.name === "no-circular");
    assert.deepEqual(
      cycles,
      [],
      `no-circular violations must be fixed, not baselined: ${cycles
        .map((v) => `${v.from} -> ${v.to}`)
        .join(", ")}`,
    );
  });

  it("AC27: no no-cross-cli-slice-imports baseline entry originates from src/cli/commands/ (commands is the composition root)", () => {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
      to: string;
    }>;
    const slice = baseline.filter(
      (v) => v.rule.name === "no-cross-cli-slice-imports",
    );
    const fromCommands = slice.filter((v) =>
      v.from.startsWith("src/cli/commands/"),
    );
    assert.deepEqual(
      fromCommands,
      [],
      `commands is the composition root and may import any slice, so no such edge should be baselined: ${fromCommands
        .map((v) => `${v.from} -> ${v.to}`)
        .join(", ")}`,
    );

    // The former peer feature-composition edges (serve mounting mcp/exec; exec
    // reusing run/telemetry) are gone: the shared MCP-protocol engine
    // (`shared/mcp-server`, `shared/mcp-tools`) and the workflow-call executor
    // (`shared/workflow-call`) now live in `src/cli/shared`, so no peer slice
    // imports another peer's private tree. The baseline must therefore carry
    // zero `no-cross-cli-slice-imports` entries — a nonzero count means a peer
    // edge was re-baselined instead of relocated.
    assert.deepEqual(
      slice,
      [],
      `no-cross-cli-slice-imports edges must be relocated into src/cli/shared, not baselined: ${slice
        .map((v) => `${v.from} -> ${v.to}`)
        .join(", ")}`,
    );
  });

  it("AC28: no deep-runtime or upward-test edge is baselined, and none recur under --no-ignore-known", () => {
    // Task contract: every `no-deep-imports-into-runtime` leftover (all test-seam
    // imports) is cleared, plus the two upward test layer edges. The baseline
    // must carry zero of these — a nonzero count means an edge was re-tracked
    // instead of retargeted to a public entry (src/runtime/index.ts / testing.ts)
    // or moved out of the wrong layer.
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Array<{
      rule: { name: string };
      from: string;
      to: string;
    }>;
    for (const rule of [
      "no-deep-imports-into-runtime",
      "layer1-parse-format-no-upward",
      "layer2-transpile-no-upward",
    ]) {
      const edges = baseline.filter((v) => v.rule.name === rule);
      assert.deepEqual(
        edges,
        [],
        `${rule} edges must be fixed, not baselined: ${edges
          .map((v) => `${v.from} -> ${v.to}`)
          .join(", ")}`,
      );
    }

    // Run the committed config on the real tree WITHOUT the baseline, so every
    // real deep-runtime/upward edge surfaces (the `--ignore-known` CI script would
    // hide any that were merely tracked). None of these rules may appear.
    const { output } = depcruise(repoRoot, [
      "src",
      "--config",
      configPath,
      "--output-type",
      "err",
    ]);
    for (const rule of [
      "no-deep-imports-into-runtime",
      "layer1-parse-format-no-upward",
      "layer2-transpile-no-upward",
    ]) {
      assert.doesNotMatch(
        output,
        new RegExp(rule),
        `a ${rule} violation is present in src/:\n${output}`,
      );
    }
  });

  it("AC29: the runtime test-seam entry (src/runtime/testing.ts) is allowlisted; a raw internal import still fails", () => {
    // Passing case: a cross-package test reaches a seam through the documented
    // test-seam entry (src/runtime/testing.ts), not a raw src/runtime/** path.
    const good = makeFixture({
      "src/cli/x.test.ts":
        'import { y } from "../runtime/testing";\nexport const x = y;\n',
      "src/runtime/testing.ts": 'export { y } from "./kernel/emit";\n',
      "src/runtime/kernel/emit.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(
        status,
        0,
        "importing the runtime test-seam entry must pass",
      );
      assert.doesNotMatch(output, /no-deep-imports-into-runtime/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }

    // Failing case: reaching a runtime internal directly still fails, even from a
    // test file — the seam surface is the ONLY sanctioned deep path.
    const bad = makeFixture({
      "src/cli/x.test.ts":
        'import { y } from "../runtime/kernel/emit";\nexport const x = y;\n',
      "src/runtime/kernel/emit.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a raw runtime internal import must fail");
      assert.match(output, /no-deep-imports-into-runtime/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });

  it("AC30: src/cli/shared importing src/cli/run is an error; shared->shared and shared->lower pass", () => {
    // Failing case: a shared file reaches into the interactive `run` slice. That
    // is exactly the edge that would make serve/mcp transitively depend on run.
    const bad = makeFixture({
      "src/cli/shared/host-run.ts":
        'import { y } from "../run/lifecycle";\nexport const x = y;\n',
      "src/cli/run/lifecycle.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "a shared -> run import must fail");
      assert.match(output, /no-shared-imports-run/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: shared importing a shared sibling or a lower-layer entry.
    const good = makeFixture({
      "src/cli/shared/host-run.ts":
        'import { y } from "./lifecycle";\nimport { z } from "../../runtime";\nexport const x = y + z;\n',
      "src/cli/shared/lifecycle.ts": "export const y = 1;\n",
      "src/runtime/index.ts": "export const z = 2;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(status, 0, "shared -> shared and shared -> lower must pass");
      assert.doesNotMatch(output, /no-shared-imports-run/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });

  it("AC31: src/config.ts importing above parse (runtime/transpile) is an error; layer-0 and src/parser.ts pass", () => {
    // Failing case: config.ts reaches up into the runtime layer.
    const bad = makeFixture({
      "src/config.ts":
        'import { y } from "./runtime/kernel/graph";\nexport const x = y;\n',
      "src/runtime/kernel/graph.ts": "export const y = 1;\n",
    });
    try {
      const { status, output } = depcruise(bad, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.notEqual(status, 0, "config.ts importing runtime must fail");
      assert.match(output, /config-only-layer0-and-parser/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }

    // Passing case: config.ts imports only a layer-0 leaf and the parse entry.
    const good = makeFixture({
      "src/config.ts":
        'import { t } from "./types";\nimport { p } from "./parser";\nexport const x = t + p;\n',
      "src/types.ts": "export const t = 1;\n",
      "src/parser.ts": "export const p = 2;\n",
    });
    try {
      const { status, output } = depcruise(good, [
        "src",
        "--config",
        configPath,
        "--output-type",
        "err",
      ]);
      assert.equal(status, 0, "config.ts importing layer 0 and src/parser.ts must pass");
      assert.doesNotMatch(output, /config-only-layer0-and-parser/);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
  });
});
