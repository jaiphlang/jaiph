import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// The published npm package must ship only the compiled runtime JavaScript the
// CLI needs at runtime — no TypeScript sources (the old `build` step copied
// src/runtime/*.ts into dist/src/runtime), no test files (tsc compiles every
// *.test.ts into dist/src), and no source maps or declaration files (not needed
// to run the bin). This guard runs `npm pack --dry-run --json` and fails if any
// unintended file would be published.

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

  const tsSources = files.filter((p) => p.endsWith(".ts"));
  assert.deepEqual(
    tsSources,
    [],
    `the package must not ship TypeScript sources (.ts / .d.ts): ${tsSources.join(", ")}`,
  );

  const maps = files.filter((p) => p.endsWith(".map"));
  assert.deepEqual(maps, [], `the package must not ship source maps: ${maps.join(", ")}`);

  // The CLI entry point and the embedded-asset accessors must still be shipped.
  assert.ok(
    files.includes("dist/src/cli.js"),
    "the package must still ship dist/src/cli.js",
  );
  assert.ok(
    files.includes("dist/src/runtime/embedded-assets.js"),
    "the package must ship the embedded-assets accessor the runtime needs",
  );
});
