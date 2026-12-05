import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { buildScripts } from "../../transpiler";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";

// Runtime behaviour of typed channels (typed-records 9/11): a typed `send` is
// delivered to a typed route target, whose first parameter is bound as a record
// so field access works, and the `inbox/NNN-<channel>.txt` audit copy holds the
// canonical JSON of the payload.

const SRC = [
  'type Finding = { path: string, severity: "low" | "high" }',
  "",
  "channel findings: Finding -> analyst",
  "",
  "script record_fields = 'printf \"%s|%s\" \"$1\" \"$2\" > got.txt'",
  "def analyst(f: Finding, chan, sender) {",
  "  record_fields(f.path, f.severity)",
  "}",
  "",
  "export def main() {",
  '  send { path: "src/a.ts", severity: "high" } -> findings',
  "}",
  "",
].join("\n");

function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-rt-typed-channel-"));
  return fn(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

test("a typed send is delivered to a typed route target with record field access", async () => {
  await withTempDir(async (root) => {
    const jh = join(root, "m.jh");
    writeFileSync(jh, SRC);
    const { scriptsDir } = buildScripts(jh, root);
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        ...process.env,
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_SCRIPTS: scriptsDir,
        JAIPH_WORKSPACE: root,
      },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain([]);
    assert.equal(status, 0);

    // The typed route target bound its first parameter as a record: `f.path` and
    // `f.severity` read the fields, not a re-stringified blob.
    assert.equal(readFileSync(join(root, "got.txt"), "utf8"), "src/a.ts|high");

    // The inbox audit copy stores the canonical JSON of the payload (compact,
    // declared field order).
    const inboxDir = join(runtime.getRunDir(), "inbox");
    const files = readdirSync(inboxDir);
    assert.deepEqual(files, ["001-findings.txt"]);
    assert.equal(
      readFileSync(join(inboxDir, "001-findings.txt"), "utf8"),
      '{"path":"src/a.ts","severity":"high"}',
    );
  });
});
