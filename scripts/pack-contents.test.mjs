import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// The published npm package must ship only compiled runtime JavaScript — no
// TypeScript sources (the old `build` step copied src/runtime/*.ts into
// dist/src/runtime) and no test files (tsc compiles every *.test.ts into
// dist/src). This guard runs `npm pack --dry-run --json` and fails if any
// `*.test.js` or any `*.ts` that is not a `*.d.ts` would be published.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The file paths `npm pack` would include, from `--dry-run --json`. */
function packedFiles() {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const parsed = JSON.parse(out);
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  return (entry.files ?? []).map((f) => f.path);
}

test("npm pack ships no test files and no TypeScript sources (except .d.ts)", () => {
  const files = packedFiles();
  assert.ok(files.length > 0, "npm pack must list some files");

  const testFiles = files.filter((p) => p.endsWith(".test.js"));
  assert.deepEqual(
    testFiles,
    [],
    `the package must not ship *.test.js files: ${testFiles.join(", ")}`,
  );

  const tsSources = files.filter((p) => p.endsWith(".ts") && !p.endsWith(".d.ts"));
  assert.deepEqual(
    tsSources,
    [],
    `the package must not ship TypeScript sources (only *.d.ts allowed): ${tsSources.join(", ")}`,
  );

  // The CLI entry point must still be in the package.
  assert.ok(
    files.includes("dist/src/cli.js"),
    "the package must still ship dist/src/cli.js",
  );
});
