// Runtime behaviour of a `${[ … ].join(", ")}` comprehension interpolation inside a
// triple-quoted prompt body: the body is interpolated before the agent runs, so the
// (echoed) prompt text carries the joined comprehension.

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { _backendSpawn } from "./prompt-backends";

/** A fake agent child that echoes the prompt text piped on stdin back on stdout. */
function fakeEchoChild(): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { destroy: () => void };
    stderr: EventEmitter & { pipe: () => void; destroy: () => void };
    stdin: { write: (c: unknown) => void; end: () => void; destroy: () => void };
    pid: number;
    kill: () => void;
  };
  const stdout = new EventEmitter() as EventEmitter & { destroy: () => void };
  stdout.destroy = () => {};
  const stderr = new EventEmitter() as EventEmitter & { pipe: () => void; destroy: () => void };
  stderr.pipe = () => {};
  stderr.destroy = () => {};
  let piped = "";
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = {
    write: (c: unknown) => {
      piped += String(c);
    },
    end: () => {
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from(piped));
        child.emit("close", 0);
      });
    },
    destroy: () => {},
  };
  child.pid = 4343;
  child.kill = () => {};
  return child;
}

test("a comprehension interpolation in a triple-quoted prompt body is expanded before the agent runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "jaiph-strcomp-prompt-"));
  const orig = _backendSpawn.spawn;
  _backendSpawn.spawn = (() => fakeEchoChild() as unknown as ReturnType<typeof _backendSpawn.spawn>) as typeof _backendSpawn.spawn;
  try {
    const jh = join(root, "flow.jh");
    writeFileSync(
      jh,
      [
        "export def main() {",
        '  const r: { files: [{ path: string }] } = { files: [{ path: "a.ts" }, { path: "b.ts" }] }',
        '  const out = prompt """',
        "    Review: ${[f.path for f in r.files].join(\", \")}",
        '    """',
        "  return out",
        "}",
        "",
      ].join("\n"),
    );
    const agent = join(root, "echo-agent");
    writeFileSync(agent, "#!/usr/bin/env bash\ncat\n", { mode: 0o755 });
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        ...process.env,
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_AGENT_BACKEND: "cursor",
        JAIPH_AGENT_COMMAND: agent,
        JAIPH_WORKSPACE: root,
      },
      cwd: root,
      suppressLiveEvents: true,
    });
    const status = await runtime.runMain([]);
    assert.equal(status, 0);
    const rf = join(runtime.getRunDir(), "return_value.txt");
    assert.ok(existsSync(rf), "return_value.txt should be written");
    assert.match(readFileSync(rf, "utf8"), /Review: a\.ts, b\.ts/);
  } finally {
    _backendSpawn.spawn = orig;
    rmSync(root, { recursive: true, force: true });
  }
});
