import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";

// Guards docs/agent-analyzability.md's CI-enforced fan-out and file-size caps:
// `npm run lint` (ESLint) keeps each production file under src/ at <= 8 runtime
// imports (import/max-dependencies) and <= 400 non-blank/non-comment lines
// (max-lines). These tests fail if the script/config are removed, if the caps
// stop catching new violations, if CI drops the step, or if a grandfathered
// file loses its explicit, justified override.
//
// Grandfathered files are ratcheted, not exempted: their per-file override pins
// each broken cap to the file's measured value today (not "off"). The ratchet
// tests assert that pinned max equals the file's current measured value, so a
// configured max above the measured value fails, and one more counted line or
// import source fails lint.

// Compiled test lives at dist/src/, so repo root is two levels up.
const repoRoot = resolve(__dirname, "../..");
const configPath = join(repoRoot, "eslint.config.mjs");
// The eslint bin, invoked directly (same binary `npm run lint` shells out to)
// so the test does not depend on npm being on PATH.
const eslintBin = join(repoRoot, "node_modules/eslint/bin/eslint.js");

// Run eslint from repoRoot (so the committed flat config and its `src/**` globs
// resolve exactly as `npm run lint` does). Returns {status, output}.
function eslint(args: string[]): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [eslintBin, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, output };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: typeof e.status === "number" ? e.status : 1,
      output: `${e.stdout ?? ""}${e.stderr ?? ""}`,
    };
  }
}

// Fixture files must live under src/ so the committed config's `src/**/*.ts`
// glob applies (ESLint resolves flat-config globs relative to the config file's
// directory; a file outside src/ would match nothing and be linted with no
// rules). We create a throwaway dir under src/, lint one file, then remove it.
function withFixture(fileName: string, content: string): {
  status: number;
  output: string;
} {
  const dir = mkdtempSync(join(repoRoot, "src", "eslint-caps-fixture-"));
  const abs = join(dir, fileName);
  writeFileSync(abs, content);
  try {
    return eslint([relative(repoRoot, abs)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The true violator set: lint the committed tree but re-enable both caps via
// CLI --rule, which overrides the per-file grandfather "off" switches. What
// remains is exactly the set of files the config grandfathers.
function grandfatheredViolators(): string[] {
  const { output } = eslint([
    "src",
    "--rule",
    JSON.stringify({
      "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
    }),
    "--rule",
    JSON.stringify({
      "import/max-dependencies": ["error", { max: 8, ignoreTypeImports: true }],
    }),
    "--format",
    "json",
  ]);
  const results = JSON.parse(output) as Array<{
    filePath: string;
    messages: Array<{ ruleId: string | null }>;
  }>;
  return results
    .filter((r) => r.messages.some((m) => m.ruleId))
    .map((r) => relative(repoRoot, r.filePath))
    .sort();
}

// The two ratcheted caps, keyed by rule id, with a builder that produces the
// rule config at a given max (the non-default options must match the real
// config so counts line up: skipBlankLines/skipComments for lines, and
// ignoreTypeImports for deps).
const CAP_RULES = ["max-lines", "import/max-dependencies"] as const;
type CapRule = (typeof CAP_RULES)[number];

function ruleConfig(ruleId: CapRule, max: number): [string, object] {
  return ruleId === "max-lines"
    ? ["error", { max, skipBlankLines: true, skipComments: true }]
    : ["error", { max, ignoreTypeImports: true }];
}

// Read the per-file max a grandfather override pins for one file/rule from the
// committed config text (undefined if it is "off" or absent). Text parsing
// mirrors AC5's path extraction and avoids down-leveling the ESM config to
// require() under the CommonJS test build. This reads the real config, so a
// stale or slackened number is caught against the measured value below.
function configuredMax(path: string, ruleId: CapRule): number | undefined {
  const config = readFileSync(configPath, "utf8");
  // Slice the single override block for `path`: from its `files: ["path"]`
  // line to the next override's `files: [` (or end of file).
  const start = config.indexOf(`files: ["${path}"]`);
  if (start < 0) return undefined;
  const rest = config.slice(start + 1);
  const nextFiles = rest.indexOf("files: [");
  const block = nextFiles < 0 ? rest : rest.slice(0, nextFiles);
  const key = ruleId.replace(/[/\\]/g, "\\$&");
  const match = block.match(
    new RegExp(`"${key}":\\s*\\[\\s*"error",\\s*\\{\\s*max:\\s*(\\d+)`),
  );
  return match ? Number(match[1]) : undefined;
}

// Lint a committed file with one cap re-enabled at `max` via --rule (which
// overrides the per-file grandfather) and the other cap off, so only `ruleId`
// is evaluated. Returns true if that rule reported a violation.
function violatesAt(path: string, ruleId: CapRule, max: number): boolean {
  const otherId = ruleId === "max-lines" ? "import/max-dependencies" : "max-lines";
  const { output } = eslint([
    path,
    "--rule",
    JSON.stringify({ [ruleId]: ruleConfig(ruleId, max) }),
    "--rule",
    JSON.stringify({ [otherId]: "off" }),
    "--format",
    "json",
  ]);
  const results = JSON.parse(output) as Array<{
    messages: Array<{ ruleId: string | null }>;
  }>;
  return results.some((r) => r.messages.some((m) => m.ruleId === ruleId));
}

// Lint a throwaway fixture with one cap set to `max` and the other off, so a
// synthetic copy (the real file grown by one line/import) is measured against
// the pinned cap exactly as the committed file is.
function withFixtureRule(
  fileName: string,
  content: string,
  ruleId: CapRule,
  max: number,
): { status: number; output: string } {
  const otherId = ruleId === "max-lines" ? "import/max-dependencies" : "max-lines";
  const dir = mkdtempSync(join(repoRoot, "src", "eslint-caps-fixture-"));
  const abs = join(dir, fileName);
  writeFileSync(abs, content);
  try {
    return eslint([
      relative(repoRoot, abs),
      "--rule",
      JSON.stringify({ [ruleId]: ruleConfig(ruleId, max) }),
      "--rule",
      JSON.stringify({ [otherId]: "off" }),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("ESLint agent-analyzability caps guard", () => {
  it("AC1: config + lint script exist and lint passes on the committed tree", () => {
    assert.ok(existsSync(configPath), "eslint.config.mjs must exist");

    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    assert.equal(
      pkg.scripts.lint,
      "eslint src --max-warnings 0",
      "package.json must wire `lint` to eslint with --max-warnings 0",
    );

    const { status } = eslint(["src", "--max-warnings", "0"]);
    assert.equal(status, 0, "npm run lint must exit 0 on the committed tree");
  });

  it("AC2: 9 distinct runtime imports fail import/max-dependencies", () => {
    const imports = Array.from(
      { length: 9 },
      (_v, i) => `import { m${i} } from "./m${i}";`,
    ).join("\n");
    const { status, output } = withFixture(
      "fanout.ts",
      `${imports}\nexport const total = ${9};\n`,
    );
    assert.notEqual(status, 0, "9 runtime imports must fail the cap of 8");
    assert.match(output, /import\/max-dependencies/);
  });

  it("AC2b: type-only imports do not count (ignoreTypeImports)", () => {
    // 8 runtime + 4 type-only imports = 9 lines but only 8 runtime deps: passes.
    const runtime = Array.from(
      { length: 8 },
      (_v, i) => `import { m${i} } from "./m${i}";`,
    ).join("\n");
    const types = Array.from(
      { length: 4 },
      (_v, i) => `import type { T${i} } from "./t${i}";`,
    ).join("\n");
    const { status } = withFixture(
      "typefanout.ts",
      `${runtime}\n${types}\nexport const total = ${8};\n`,
    );
    assert.equal(status, 0, "type-only imports must not count toward the cap");
  });

  it("AC3: >400 non-blank/non-comment lines fail max-lines", () => {
    const body = Array.from(
      { length: 401 },
      (_v, i) => `export const line${i} = ${i};`,
    ).join("\n");
    const { status, output } = withFixture("toolong.ts", `${body}\n`);
    assert.notEqual(status, 0, "401 code lines must fail the cap of 400");
    assert.match(output, /max-lines/);
  });

  it("AC3b: blank and comment lines are skipped by max-lines", () => {
    // 400 code lines padded with blanks and comments stays within the cap.
    const parts: string[] = [];
    for (let i = 0; i < 400; i++) {
      parts.push(`export const line${i} = ${i};`);
      parts.push("");
      parts.push("// filler comment line");
    }
    const { status } = withFixture("padded.ts", `${parts.join("\n")}\n`);
    assert.equal(status, 0, "blank/comment lines must not count toward max-lines");
  });

  it("AC4: ci.yml runs npm run lint on the unit-test job", () => {
    const ci = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
    assert.match(ci, /npm run lint/);
  });

  it("AC5: every grandfathered file has an explicit, justified override", () => {
    const violators = grandfatheredViolators();
    assert.ok(
      violators.length > 0,
      "caps must actually bite: expected pre-existing violators to grandfather",
    );

    const config = readFileSync(configPath, "utf8");
    const configLines = config.split("\n");

    // The set of concrete single-file paths the config grandfathers (exclude the
    // main `files: ["src/**/*.ts", ...]` glob entry, which contains a `*`).
    const declared = Array.from(
      config.matchAll(/"(src\/[^"*]+\.tsx?)"/g),
      (m) => m[1],
    ).sort();

    // The committed grandfather list must match reality exactly: no stale
    // entries (over-grandfathering) and no missing ones (which AC1 already
    // catches, but assert here for a precise message).
    assert.deepEqual(
      declared,
      violators,
      "grandfather overrides must list exactly the files that violate a cap",
    );

    // Each grandfathered file needs a one-line justification: the line directly
    // above its `files:` entry must be a `//` comment.
    for (const path of violators) {
      const idx = configLines.findIndex((l) => l.includes(`files: ["${path}"]`));
      assert.ok(idx > 0, `override for ${path} must be a single-file files array`);
      assert.match(
        configLines[idx - 1].trim(),
        /^\/\//,
        `grandfathered ${path} must have a one-line justification comment`,
      );
    }
  });

  it("AC6: each exempt file pins both caps to its measured value (ratchet, no slack)", () => {
    const files = grandfatheredViolators();
    assert.ok(files.length > 0, "expected grandfathered files to ratchet");

    for (const path of files) {
      for (const ruleId of CAP_RULES) {
        const max = configuredMax(path, ruleId);
        assert.equal(
          typeof max,
          "number",
          `${path} must pin a numeric ${ruleId} max (a ratchet, not "off")`,
        );
        const pinned = max as number;
        // At the pinned max the committed file passes => pinned >= measured.
        assert.equal(
          violatesAt(path, ruleId, pinned),
          false,
          `${path} must pass ${ruleId} at its pinned max ${pinned}`,
        );
        // At one below it fails => pinned <= measured. Together pinned ==
        // measured, so a configured max above the measured value fails here.
        assert.equal(
          violatesAt(path, ruleId, pinned - 1),
          true,
          `${path} ${ruleId} max ${pinned} must equal the measured value ` +
            "(no slack above it)",
        );
      }
    }
  });

  it("AC7: adding one line or import source to an exempt file fails its pinned cap", () => {
    const files = grandfatheredViolators();
    assert.ok(files.length > 0, "expected grandfathered files to ratchet");

    for (const path of files) {
      const content = readFileSync(join(repoRoot, path), "utf8");

      // One extra counted line over the file's current body fails max-lines at
      // the pinned cap (deps rule off, so only the line cap is under test).
      const maxLines = configuredMax(path, "max-lines") as number;
      const grown = `${content}\nexport const __ratchet_extra_line = 1;\n`;
      const lineRun = withFixtureRule("grown.ts", grown, "max-lines", maxLines);
      assert.notEqual(
        lineRun.status,
        0,
        `one more counted line in ${path} must fail max-lines at ${maxLines}`,
      );
      assert.match(lineRun.output, /max-lines/);

      // One brand-new import source over the current fan-out fails the deps cap.
      const maxDeps = configuredMax(path, "import/max-dependencies") as number;
      const moreDeps =
        `import { __ratchetExtraDep } from "./__ratchet_extra_dep_source";\n` +
        content;
      const depRun = withFixtureRule(
        "moredeps.ts",
        moreDeps,
        "import/max-dependencies",
        maxDeps,
      );
      assert.notEqual(
        depRun.status,
        0,
        `one more import source in ${path} must fail the deps cap at ${maxDeps}`,
      );
      assert.match(depRun.output, /import\/max-dependencies/);
    }
  });
});
