import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { verifyRunJournal } from "../src/runtime";

// `jaiph run --raw` now gets a run id (JAIPH_RUN_ID) and always generates a
// fresh audit-chain key through the single host launcher, so its journal is
// keyed and verifiable like every other run. This pins both: the journal
// carries a run id, and verifyRunJournal confirms the chain.

function latestRunDir(runsRoot: string): string {
  if (!existsSync(runsRoot)) return "";
  let best = "";
  let bestMtime = 0;
  for (const d of readdirSync(runsRoot, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dayPath = join(runsRoot, d.name);
    for (const run of readdirSync(dayPath, { withFileTypes: true })) {
      if (!run.isDirectory()) continue;
      const p = join(dayPath, run.name);
      const st = statSync(p);
      if (st.mtimeMs >= bestMtime) {
        bestMtime = st.mtimeMs;
        best = p;
      }
    }
  }
  return best;
}

test("jaiph run --raw: journal is keyed with a run id and verifies", () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-raw-journal-"));
  try {
    const cliPath = join(process.cwd(), "dist/src/cli.js");
    const jh = join(root, "app.jh");
    writeFileSync(
      jh,
      [
        "script hi = 'echo \"hello-raw\"'",
        "",
        "export def main() {",
        "  log \"raw-run-marker\"",
        "  hi()",
        "}",
        "",
      ].join("\n"),
    );

    const runsRoot = join(root, ".jaiph/runs");
    const runResult = spawnSync("node", [cliPath, "run", "--raw", jh], {
      encoding: "utf8",
      cwd: root,
      env: {
        ...process.env,
        JAIPH_RUNS_DIR: runsRoot,
        PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
      },
    });
    assert.equal(runResult.status, 0, runResult.stderr);

    const runDir = latestRunDir(runsRoot);
    assert.ok(runDir, "raw mode must write a run dir");
    const summaryPath = join(runDir, "run_summary.jsonl");
    assert.equal(existsSync(summaryPath), true, "raw mode must write run_summary.jsonl");

    const events = readFileSync(summaryPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(events.length > 0, "journal must have events");

    // Every event carries the same non-empty run id (the host-chosen JAIPH_RUN_ID).
    const runIds = new Set(events.map((e) => e.run_id));
    assert.equal(runIds.size, 1, `journal run ids must be consistent: ${[...runIds].join(",")}`);
    const runId = [...runIds][0];
    assert.ok(typeof runId === "string" && runId.length > 0, "journal must carry a run id");

    // The run was keyed host-side, so the audit chain must verify.
    const verdict = verifyRunJournal(runDir);
    assert.equal(verdict.verified, true, "raw run must be a keyed run");
    assert.equal(verdict.ok, true, verdict.error ?? "audit chain must verify");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
