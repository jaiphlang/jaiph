import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// The engineer loop runs its own programs under `.jaiph/`. A language change
// that leaves one of them failing to compile stops the loop at its next start —
// exactly what commit 858b2b58 did to `.jaiph/docs_parity.jh` (fixed in
// 5bf521b8), which `npm test` did not catch. These tests run the built CLI
// against the directory so that gap can never reopen silently.
//
// `compile` only validates (it never spawns the def runner), so it is both safe
// to run here and fast. `jaiph test .jaiph` compiles and runs the `*.test.jh`
// suite with the prompts those tests already mock, so no agent backend is ever
// spawned. Full CLI exit code + stderr is asserted (no partial matching).
// The stdlib usage reader's tests need stand-ins for `claude` and
// `cursor-agent` (see the header of .jaiph/libs/jaiphlang/usage.test.jh).

const REPO_ROOT = process.cwd();
const CLI = join(REPO_ROOT, "dist/src/cli.js");
const USAGE_STANDIN = 'bash "$JAIPH_RUN_DIR/../../../usage-standin.sh"';

test("jaiph compile .jaiph reports no diagnostics", () => {
  const res = spawnSync("node", [CLI, "compile", ".jaiph"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    res.status,
    0,
    `jaiph compile .jaiph exited ${res.status} (any diagnostic fails the loop's own programs):\n${res.stderr}${res.stdout}`,
  );
  assert.equal(res.stderr.trim(), "", `jaiph compile .jaiph printed diagnostics:\n${res.stderr}`);
});

test("jaiph test .jaiph passes with its mocked prompts", () => {
  const res = spawnSync("node", [
    CLI,
    "test",
    "--env",
    `JAIPH_USAGE_CLAUDE_CMD=${USAGE_STANDIN}`,
    "--env",
    `JAIPH_USAGE_CURSOR_CMD=${USAGE_STANDIN}`,
    "--env",
    "JAIPH_USAGE_TIMEOUT=2",
    ".jaiph",
  ], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    res.status,
    0,
    `jaiph test .jaiph exited ${res.status}:\n${res.stderr}${res.stdout}`,
  );
});
