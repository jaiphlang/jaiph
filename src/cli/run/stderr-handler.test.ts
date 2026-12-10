import test from "node:test";
import assert from "node:assert/strict";
import { createRunEmitter } from "./emitter";
import { registerTTYSubscriber, type TTYContext } from "./stderr-handler";
import type { StepEvent } from "../shared/events";

test("registerTTYSubscriber: STEP_END fallback indent uses event depth", () => {
  const emitter = createRunEmitter();
  const ctx: TTYContext = {
    isTTY: false,
    colorEnabled: false,
    startedAt: Date.now(),
    runningInterval: undefined,
    nonTTYHeartbeatInterval: undefined,
    nonTTYHeartbeatStep: null,
  };
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown as (chunk: string) => boolean) = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as unknown as typeof process.stdout.write;

  try {
    registerTTYSubscriber(emitter, ctx);
    const event: StepEvent = {
      type: "STEP_END",
      func: "jaiph::prompt",
      kind: "prompt",
      name: "prompt",
      model: "",
      ts: "2026-01-01T00:00:00Z",
      status: 0,
      elapsed_ms: 1000,
      out_file: "",
      err_file: "",
      id: "run:1:2",
      parent_id: "run:1:1",
      seq: 2,
      depth: 2,
      run_id: "run-1",
      params: [],
      dispatched: false,
      channel: "",
      out_content: "",
      err_content: "",
      async_indices: [],
      index: null,
    };
    emitter.emit("step_end", { event, eventId: "missing-start-id", isRoot: false });
  } finally {
    (process.stdout.write as unknown as typeof process.stdout.write) = originalWrite as typeof process.stdout.write;
  }

  const output = writes.join("");
  assert.match(output, /^  ·   ✓ prompt prompt \(1s\)\n$/);
});

test("registerTTYSubscriber: stderr_line renders immediately in TTY mode", () => {
  const emitter = createRunEmitter();
  const ctx: TTYContext = {
    isTTY: true,
    colorEnabled: false,
    startedAt: Date.now(),
    runningInterval: undefined,
    nonTTYHeartbeatInterval: undefined,
    nonTTYHeartbeatStep: null,
  };
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown as (chunk: string) => boolean) = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as unknown as typeof process.stdout.write;

  try {
    registerTTYSubscriber(emitter, ctx);
    emitter.emit("stderr_line", {
      line: "workflow helper: compiling scripts",
    });
  } finally {
    (process.stdout.write as unknown as typeof process.stdout.write) = originalWrite as typeof process.stdout.write;
  }

  const output = writes.join("");
  assert.equal(output, "workflow helper: compiling scripts\n");
});

test("registerTTYSubscriber: LOG is blue, LOGWARN yellow, LOGERR red when color enabled", () => {
  const emitter = createRunEmitter();
  const ctx: TTYContext = {
    isTTY: true,
    colorEnabled: true,
    startedAt: Date.now(),
    runningInterval: undefined,
    nonTTYHeartbeatInterval: undefined,
    nonTTYHeartbeatStep: null,
  };
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown as (chunk: string) => boolean) = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as unknown as typeof process.stdout.write;

  try {
    registerTTYSubscriber(emitter, ctx);
    emitter.emit("log", { type: "LOG", message: "info", depth: 1, async_indices: [] });
    emitter.emit("log", { type: "LOGWARN", message: "warn", depth: 1, async_indices: [] });
    emitter.emit("log", { type: "LOGERR", message: "err", depth: 1, async_indices: [] });
  } finally {
    (process.stdout.write as unknown as typeof process.stdout.write) = originalWrite as typeof process.stdout.write;
  }

  const output = writes.join("");
  assert.match(output, /\u001b\[34mℹ info\u001b\[0m/);
  assert.match(output, /\u001b\[33m⚠ warn\u001b\[0m/);
  assert.match(output, /\u001b\[31m! err\u001b\[0m/);
});

test("registerTTYSubscriber: log subscriber strips terminal control sequences", () => {
  const emitter = createRunEmitter();
  const ctx: TTYContext = {
    isTTY: true,
    colorEnabled: false, // colors off so any ESC left would be from the message
    startedAt: Date.now(),
    runningInterval: undefined,
    nonTTYHeartbeatInterval: undefined,
    nonTTYHeartbeatStep: null,
  };
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown as (chunk: string) => boolean) = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as unknown as typeof process.stdout.write;

  try {
    registerTTYSubscriber(emitter, ctx);
    // A LOG carrying OSC 52 (clipboard) and a cursor-up CSI.
    emitter.emit("log", {
      type: "LOG",
      message: "model said \x1b]52;c;QUJDRA==\x07\x1b[3Ahi",
      depth: 1,
      async_indices: [],
    });
  } finally {
    (process.stdout.write as unknown as typeof process.stdout.write) = originalWrite as typeof process.stdout.write;
  }

  const output = writes.join("");
  assert.ok(!/[\x1b\x80-\x9f]/.test(output), "no ESC or C1 byte reaches the operator's terminal");
  assert.ok(output.includes("model said hi"), "the visible text survives");
});

test("registerTTYSubscriber: stderr_line strips terminal control sequences (non-TTY)", () => {
  const emitter = createRunEmitter();
  const ctx: TTYContext = {
    isTTY: false,
    colorEnabled: false,
    startedAt: Date.now(),
    runningInterval: undefined,
    nonTTYHeartbeatInterval: undefined,
    nonTTYHeartbeatStep: null,
  };
  const writes: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown as (chunk: string) => boolean) = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as unknown as typeof process.stderr.write;

  try {
    registerTTYSubscriber(emitter, ctx);
    emitter.emit("stderr_line", { line: "raw \x1b]52;c;QUJDRA==\x07\x1b[2Kstderr" });
  } finally {
    (process.stderr.write as unknown as typeof process.stderr.write) = originalWrite as typeof process.stderr.write;
  }

  const output = writes.join("");
  assert.ok(!/[\x1b\x80-\x9f]/.test(output), "no ESC or C1 byte reaches the operator's stderr");
  assert.equal(output, "raw stderr\n");
});
