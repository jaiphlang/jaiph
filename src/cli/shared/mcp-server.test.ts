import test from "node:test";
import assert from "node:assert/strict";
import { McpServer, type McpCallResult, type McpCallContext, type McpHttpScope } from "./mcp-server";
import type { McpToolSpec } from "./mcp-tools";

/** A promise plus its resolver, so a fake `callTool` can settle on command. */
function deferred(): { promise: Promise<McpCallResult>; resolve: (r: McpCallResult) => void } {
  let resolve!: (r: McpCallResult) => void;
  const promise = new Promise<McpCallResult>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const BUILD_TOOL: McpToolSpec = {
  name: "build",
  def: "build",
  description: "Builds the target.",
  params: ["target"],
  inputSchema: {
    type: "object",
    properties: { target: { type: "string" } },
    required: ["target"],
    additionalProperties: false,
  },
};

function makeServer(overrides?: {
  callTool?: (spec: McpToolSpec, args: Record<string, string>, ctx: McpCallContext) => Promise<McpCallResult>;
  tools?: McpToolSpec[];
}) {
  const written: Array<Record<string, unknown>> = [];
  const logged: string[] = [];
  const server = new McpServer({
    serverVersion: "0.0.0-test",
    getTools: () => overrides?.tools ?? [BUILD_TOOL],
    callTool: overrides?.callTool ?? (async () => ({ text: "done", isError: false })),
    write: (m) => written.push(m),
    log: (m) => logged.push(m),
  });
  return { server, written, logged };
}

async function initialize(server: McpServer): Promise<void> {
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
  );
}

// === initialize ===

test("initialize: echoes a supported protocol version and advertises tools", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  const res = written[0] as { id: number; result: Record<string, unknown> };
  assert.equal(res.id, 0);
  assert.equal((res.result as { protocolVersion: string }).protocolVersion, "2025-06-18");
  assert.deepEqual((res.result as { capabilities: unknown }).capabilities, { tools: { listChanged: true } });
  assert.deepEqual((res.result as { serverInfo: { name: string; title: string } }).serverInfo, {
    name: "jaiph",
    title: "Jaiph",
    version: "0.0.0-test",
  });
});

test("initialize: falls back to the latest known version for unknown requests", async () => {
  const { server, written } = makeServer();
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01" } }),
  );
  const res = written[0] as { result: { protocolVersion: string } };
  assert.equal(res.result.protocolVersion, "2025-06-18");
});

// === tools/list ===

test("tools/list: returns name, description, inputSchema", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  const res = written[1] as { result: { tools: Array<Record<string, unknown>> } };
  assert.equal(res.result.tools.length, 1);
  assert.deepEqual(res.result.tools[0], {
    name: "build",
    description: "Builds the target.",
    inputSchema: BUILD_TOOL.inputSchema,
  });
});

test("tools/list: refused with -32003 when the HTTP scope lacks inspect; allowed with no scope (stdio)", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  const list = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });

  // HTTP scope without inspect → JSON-RPC not-authorized, no tools array.
  const noInspect: McpHttpScope = { owner: "alice", canCancel: false, canInspect: false };
  await server.handleLine(list, (m) => written.push(m), noInspect);
  const refused = written[1] as { id: number; error: { code: number }; result?: unknown };
  assert.equal(refused.id, 2);
  assert.equal(refused.error.code, -32003, "a principal without inspect is refused");
  assert.equal("result" in refused, false, "the refusal carries no result (no tool list leaks)");

  // No scope (stdio, a trusted local client) → the full list.
  await server.handleLine(list);
  const allowed = written[2] as { result: { tools: Array<Record<string, unknown>> } };
  assert.equal(allowed.result.tools.length, 1, "stdio (no scope) still lists tools");
  assert.equal(allowed.result.tools[0].name, "build");
});

// === tools/call ===

test("tools/call: maps arguments by name and returns text content", async () => {
  const calls: Array<{ def: string; args: Record<string, string> }> = [];
  const { server, written } = makeServer({
    callTool: async (spec, args) => {
      calls.push({ def: spec.def, args });
      return { text: "built app", isError: false };
    },
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "build", arguments: { target: "app" } },
    }),
  );
  assert.deepEqual(calls, [{ def: "build", args: { target: "app" } }]);
  const res = written[1] as { result: { content: unknown; isError: boolean } };
  assert.deepEqual(res.result.content, [{ type: "text", text: "built app" }]);
  assert.equal(res.result.isError, false);
});

test("tools/call: workflow failure surfaces as isError result, not protocol error", async () => {
  const { server, written } = makeServer({
    callTool: async () => ({ text: "workflow build failed (exit 1)", isError: true }),
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  const res = written[1] as { result: { isError: boolean }; error?: unknown };
  assert.equal(res.error, undefined);
  assert.equal(res.result.isError, true);
});

test("tools/call: unknown tool is invalid params", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope", arguments: {} } }),
  );
  const res = written[1] as { error: { code: number; message: string } };
  assert.equal(res.error.code, -32602);
  assert.match(res.error.message, /unknown tool/);
});

test("tools/call: missing required argument is invalid params", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "build", arguments: {} } }),
  );
  const res = written[1] as { error: { code: number; message: string } };
  assert.equal(res.error.code, -32602);
  assert.match(res.error.message, /target/);
});

test("tools/call: unexpected argument key is invalid params", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "build", arguments: { target: "x", bogus: "y" } },
    }),
  );
  const res = written[1] as { error: { code: number; message: string } };
  assert.equal(res.error.code, -32602);
  assert.match(res.error.message, /bogus/);
});

test("tools/call: a crashing callTool becomes an internal JSON-RPC error", async () => {
  const { server, written, logged } = makeServer({
    callTool: async () => {
      throw new Error("spawn ENOENT");
    },
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  const res = written[1] as { error: { code: number } };
  assert.equal(res.error.code, -32603);
  assert.equal(logged.length, 1);
});

// === typed parameters, type errors, and structured output ===

const POINT_RECORD = {
  type: "object",
  properties: { x: { type: "number" } },
  required: ["x"],
  additionalProperties: false,
} as const;

/** A tool with a typed record parameter and a definite record return. */
const POINT_TOOL: McpToolSpec = {
  name: "point",
  def: "point",
  description: "Makes a point.",
  params: ["p"],
  inputSchema: { type: "object", properties: { p: { ...POINT_RECORD } }, required: ["p"], additionalProperties: false },
  paramTypes: { p: { kind: "record", fields: [{ name: "x", optional: false, type: { kind: "scalar", type: "number" } }] } },
  outputSchema: { ...POINT_RECORD },
};

test("tools/list: advertises outputSchema for a record-returning tool", async () => {
  const { server, written } = makeServer({ tools: [POINT_TOOL] });
  await initialize(server);
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  const res = written[1] as { result: { tools: Array<Record<string, unknown>> } };
  assert.deepEqual(res.result.tools[0].outputSchema, POINT_TOOL.outputSchema);
  // The untyped BUILD_TOOL has no outputSchema key.
  const { server: s2, written: w2 } = makeServer();
  await initialize(s2);
  await s2.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  const res2 = w2[1] as { result: { tools: Array<Record<string, unknown>> } };
  assert.ok(!("outputSchema" in res2.result.tools[0]));
});

test("tools/call: a native object argument is canonicalised to JSON text for the run", async () => {
  const seen: Array<Record<string, string>> = [];
  const { server } = makeServer({
    tools: [POINT_TOOL],
    callTool: async (_spec, args) => {
      seen.push(args);
      return { text: '{"x":1}', isError: false };
    },
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "point", arguments: { p: { x: 1 } } } }),
  );
  assert.deepEqual(seen, [{ p: '{"x":1}' }]);
});

test("tools/call: a type error is an isError result with the argument message, not a protocol error", async () => {
  const { server, written } = makeServer({ tools: [POINT_TOOL] });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "point", arguments: { p: { x: "not a number" } } },
    }),
  );
  const res = written[1] as { result?: { isError: boolean; content: Array<{ text: string }> }; error?: unknown };
  assert.equal(res.error, undefined);
  assert.equal(res.result?.isError, true);
  assert.match(res.result!.content[0].text, /^argument "p": /);
});

test("tools/call: an argument with a NUL byte is an isError result and never spawns a run", async () => {
  let calls = 0;
  const { server, written } = makeServer({
    callTool: async () => {
      calls += 1;
      return { text: "built", isError: false };
    },
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "build", arguments: { target: "a\u0000b" } },
    }),
  );
  const res = written[1] as { result?: { isError: boolean; content: Array<{ text: string }> }; error?: unknown };
  assert.equal(res.error, undefined, "a NUL argument is a tool error result, not a protocol error");
  assert.equal(res.result?.isError, true);
  assert.match(res.result!.content[0].text, /argument "target": must not contain a NUL byte/);
  assert.equal(calls, 0, "rejected before callTool, so no run (and no temp file) was created");
});

test("tools/call: an argument over the per-argument byte limit is an isError result", async () => {
  let calls = 0;
  const { server, written } = makeServer({
    callTool: async () => {
      calls += 1;
      return { text: "built", isError: false };
    },
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "build", arguments: { target: "a".repeat(64 * 1024 + 1) } },
    }),
  );
  const res = written[1] as { result?: { isError: boolean; content: Array<{ text: string }> }; error?: unknown };
  assert.equal(res.error, undefined);
  assert.equal(res.result?.isError, true);
  assert.match(res.result!.content[0].text, /argument "target": must be at most \d+ bytes/);
  assert.equal(calls, 0, "rejected before callTool, so no run (and no temp file) was created");
});

test("tools/call: a record-returning tool carries structuredContent plus the canonical text block", async () => {
  const { server, written } = makeServer({
    tools: [POINT_TOOL],
    callTool: async () => ({ text: '{"x":1}', isError: false }),
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "point", arguments: { p: { x: 1 } } } }),
  );
  const res = written[1] as { result: { content: Array<{ type: string; text: string }>; structuredContent: unknown } };
  assert.deepEqual(res.result.content, [{ type: "text", text: '{"x":1}' }]);
  assert.deepEqual(res.result.structuredContent, { x: 1 });
});

// === progress notifications & cancellation ===

test("tools/call with progressToken: monotonic progress before the response, none after", async () => {
  let captured: McpCallContext | undefined;
  const call = deferred();
  const { server, written } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      captured = ctx;
      return call.promise;
    },
  });
  await initialize(server);
  const callP = server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "build", arguments: { target: "app" }, _meta: { progressToken: "tok" } },
    }),
  );
  // Two step events arrive while the run is in flight.
  captured!.onStep!("run", "compile");
  captured!.onStep!("run", "link");
  // The run finishes and its response is sent.
  call.resolve({ text: "built", isError: false });
  await callP;
  // A late step event (after the response) must NOT produce a notification.
  captured!.onStep!("run", "late");

  const progress = written.filter((m) => m.method === "notifications/progress");
  assert.equal(progress.length, 2, "exactly the two in-flight step events notify");
  assert.deepEqual(progress[0].params, { progressToken: "tok", progress: 1, message: "run compile" });
  assert.deepEqual(progress[1].params, { progressToken: "tok", progress: 2, message: "run link" });

  // The response for id 20 exists and follows both progress notifications.
  const responseIdx = written.findIndex((m) => m.id === 20);
  const lastProgressIdx = written.map((m) => m.method).lastIndexOf("notifications/progress");
  assert.ok(responseIdx > lastProgressIdx, "progress must precede the response");
});

test("tools/call without progressToken: no onStep and no progress notifications", async () => {
  let captured: McpCallContext | undefined;
  const { server, written } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      captured = ctx;
      return { text: "ok", isError: false };
    },
  });
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  assert.equal(captured!.onStep, undefined, "no progressToken means no step forwarding");
  assert.equal(written.filter((m) => m.method === "notifications/progress").length, 0);
});

test("notifications/cancelled: kills the in-flight call, sends no response, keeps serving", async () => {
  let cancelled = false;
  const call = deferred();
  const { server, written } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      // The executor registers its terminator; cancellation resolves the run.
      ctx.onCancelHandle?.(() => {
        cancelled = true;
        call.resolve({ text: "terminated by signal SIGINT", isError: true });
      });
      return call.promise;
    },
  });
  await initialize(server);
  const callP = server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 22 } }),
  );
  await callP;

  assert.equal(cancelled, true, "the child terminator ran");
  assert.equal(written.find((m) => m.id === 22), undefined, "a cancelled call sends no response");

  // The server still answers subsequent requests.
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 23, method: "ping" }));
  assert.deepEqual(written.find((m) => m.id === 23), { jsonrpc: "2.0", id: 23, result: {} });
});

test("notifications/cancelled arriving before the child spawns cancels once registered", async () => {
  let cancelled = false;
  let registerCancel: (() => void) | undefined;
  const call = deferred();
  const { server } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      // Defer registering the terminator until after the cancel notification.
      registerCancel = () => ctx.onCancelHandle?.(() => {
        cancelled = true;
        call.resolve({ text: "terminated", isError: true });
      });
      return call.promise;
    },
  });
  await initialize(server);
  const callP = server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 24, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 24 } }),
  );
  // The executor only now spawns the child and registers its terminator.
  registerCancel!();
  await callP;
  assert.equal(cancelled, true, "a cancel that predates the child still terminates it");
});

test("cancelAll: kills every in-flight run but still delivers each isError response", async () => {
  // Shutdown drain-then-cancel: unlike a client cancellation, the calls are not
  // marked cancelled, so each killed run must settle with a normal response.
  const killed: number[] = [];
  const calls = [deferred(), deferred()];
  let callIndex = 0;
  const { server, written } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      const i = callIndex++;
      ctx.onCancelHandle?.(() => {
        killed.push(i);
        calls[i].resolve({ text: "workflow build terminated by signal SIGINT", isError: true });
      });
      return calls[i].promise;
    },
  });
  await initialize(server);
  const p1 = server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  const p2 = server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "build", arguments: { target: "y" } } }),
  );

  server.cancelAll();
  await Promise.all([p1, p2]);

  assert.deepEqual(killed.sort(), [0, 1], "every in-flight run's terminator ran");
  for (const id of [30, 31]) {
    const res = written.find((m) => m.id === id) as { result: { isError: boolean } } | undefined;
    assert.ok(res, `call ${id} still got a response (drain can settle)`);
    assert.equal(res.result.isError, true, `call ${id} reports the termination as an error result`);
  }
});

test("notifications/cancelled for an unknown request id is a harmless no-op", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999 } }),
  );
  // Only the initialize response was written; the notification did nothing.
  assert.equal(written.length, 1);
});

// === protocol plumbing ===

test("ping: responds with an empty result", async () => {
  const { server, written } = makeServer();
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }));
  assert.deepEqual(written[0], { jsonrpc: "2.0", id: 9, result: {} });
});

test("notifications are ignored (no response written)", async () => {
  const { server, written } = makeServer();
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: {} }));
  assert.equal(written.length, 0);
});

test("invalid JSON produces a parse error with null id", async () => {
  const { server, written } = makeServer();
  await server.handleLine("{not json");
  const res = written[0] as { id: null; error: { code: number } };
  assert.equal(res.id, null);
  assert.equal(res.error.code, -32700);
});

test("a non-object JSON message is an invalid request with null id", async () => {
  const { server, written } = makeServer();
  await server.handleLine("[1, 2, 3]");
  const res = written[0] as { id: null; error: { code: number } };
  assert.equal(res.id, null);
  assert.equal(res.error.code, -32600);
});

test("unknown request method is method-not-found", async () => {
  const { server, written } = makeServer();
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "resources/list" }));
  const res = written[0] as { error: { code: number } };
  assert.equal(res.error.code, -32601);
});

test("blank lines are ignored", async () => {
  const { server, written } = makeServer();
  await server.handleLine("");
  await server.handleLine("   ");
  assert.equal(written.length, 0);
});

// === notifyToolsChanged ===

test("notifyToolsChanged: emits only after initialize", () => {
  const { server, written } = makeServer();
  server.notifyToolsChanged();
  assert.equal(written.length, 0);
});

test("notifyToolsChanged: emits the list_changed notification once initialized", async () => {
  const { server, written } = makeServer();
  await initialize(server);
  server.notifyToolsChanged();
  assert.deepEqual(written[1], { jsonrpc: "2.0", method: "notifications/tools/list_changed" });
});

// === HTTP scope: per-principal cancellation + per-call isolation ===
//
// Over the HTTP transport (`jaiph serve`) handleLine carries a scope: it isolates
// each tools/call under a server-generated key, scopes a notifications/cancelled
// to the sending principal + its cancel capability, and hands back each call's
// exact cancel handle. stdio (no scope) is unaffected.

test("handleLine scope: notifications/cancelled cancels only the sending principal's call", async () => {
  let cancelled = false;
  const call = deferred();
  const { server } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      ctx.onCancelHandle?.(() => {
        cancelled = true;
        call.resolve({ text: "terminated by signal SIGINT", isError: true });
      });
      return call.promise;
    },
  });
  await initialize(server);
  const alice: McpHttpScope = { owner: "alice", canCancel: true, canInspect: true };
  const bob: McpHttpScope = { owner: "bob", canCancel: true, canInspect: true };
  const callP = server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
    () => {},
    alice,
  );
  // Bob tries to cancel alice's request id 1 → no-op (different owner).
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }),
    () => {},
    bob,
  );
  assert.equal(cancelled, false, "a different principal cannot cancel the call");
  // Alice cancels her own.
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }),
    () => {},
    alice,
  );
  await callP;
  assert.equal(cancelled, true, "the owning principal's cancel takes effect");
});

test("handleLine scope: a principal without the cancel capability cannot cancel its own call", async () => {
  let cancelled = false;
  const call = deferred();
  const { server } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      ctx.onCancelHandle?.(() => {
        cancelled = true;
        call.resolve({ text: "terminated", isError: true });
      });
      return call.promise;
    },
  });
  await initialize(server);
  const carol: McpHttpScope = { owner: "carol", canCancel: false, canInspect: true };
  const callP = server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
    () => {},
    carol,
  );
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }),
    () => {},
    carol,
  );
  assert.equal(cancelled, false, "no cancel capability means the notification is a no-op");
  call.resolve({ text: "done", isError: false }); // settle so the call drains
  await callP;
});

test("handleLine scope: two calls sharing a client id are independent; a captured handle cancels exactly one", async () => {
  const calls = [deferred(), deferred()];
  let i = 0;
  const { server } = makeServer({
    callTool: async (_spec, _args, ctx) => {
      const idx = i++;
      ctx.onCancelHandle?.(() => calls[idx].resolve({ text: `cancelled ${idx}`, isError: true }));
      return calls[idx].promise;
    },
  });
  await initialize(server);
  const captured: Array<() => void> = [];
  const scopeFor = (): McpHttpScope => ({ owner: "op", canCancel: true, canInspect: true, registerCanceller: (fn) => void captured.push(fn) });
  const sinkA: Array<Record<string, unknown>> = [];
  const sinkB: Array<Record<string, unknown>> = [];
  const line = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "build", arguments: { target: "x" } } });
  const pA = server.handleLine(line, (m) => void sinkA.push(m), scopeFor());
  const pB = server.handleLine(line, (m) => void sinkB.push(m), scopeFor());
  await new Promise((r) => setImmediate(r));
  assert.equal(captured.length, 2, "each same-id call registered its own cancel handle");
  // Cancel only the first through its captured handle; finish the second cleanly.
  captured[0]();
  calls[1].resolve({ text: "done b", isError: false });
  await Promise.all([pA, pB]);
  assert.equal(sinkA.find((m) => m.id === 7), undefined, "the cancelled call sends no response");
  const resB = sinkB.find((m) => m.id === 7) as { result: { content: [{ text: string }] } };
  assert.equal(resB.result.content[0].text, "done b", "the other same-id call returns its own result");
});

// === per-line write routing (HTTP transport) ===
//
// `jaiph serve` reuses one McpServer across concurrent HTTP POSTs, routing each
// message's replies to that request's own response via handleLine(line, write).
// These pin that the per-call sink — not the constructor write — receives the
// reply, and that two overlapping calls never cross-talk.

test("handleLine(line, write): routes the reply to the per-call sink, not the transport default", async () => {
  const { server, written } = makeServer();
  const sink: Array<Record<string, unknown>> = [];
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), (m) => sink.push(m));
  assert.equal(written.length, 0, "constructor write is untouched");
  assert.equal((sink[0] as { id: number }).id, 1);
  assert.ok((sink[0] as { result: unknown }).result);
});

test("handleLine(line, write): concurrent calls keep their progress + reply on their own sink", async () => {
  // Two tools/call requests interleave; each gets a distinct progressToken and a
  // distinct sink. The AsyncLocalStorage routing must keep every notification and
  // response on the sink of the call that produced it.
  const gates: Record<string, () => void> = {};
  const { server } = makeServer({
    callTool: (spec, args, ctx) =>
      new Promise((resolve) => {
        ctx.onStep?.("def", spec.def);
        gates[args.target] = () => {
          ctx.onStep?.("script", spec.def);
          resolve({ text: `done ${args.target}`, isError: false });
        };
      }),
  });
  const sinkA: Array<Record<string, unknown>> = [];
  const sinkB: Array<Record<string, unknown>> = [];
  const call = (id: number, target: string, token: string, sink: Array<Record<string, unknown>>): Promise<void> =>
    server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "build", arguments: { target }, _meta: { progressToken: token } } }),
      (m) => sink.push(m),
    );
  const pA = call(1, "a", "tok-a", sinkA);
  const pB = call(2, "b", "tok-b", sinkB);
  // Let both calls register their onStep before resolving; then finish A then B.
  await new Promise((r) => setImmediate(r));
  gates["a"]();
  gates["b"]();
  await Promise.all([pA, pB]);

  const tokens = (sink: Array<Record<string, unknown>>): Set<unknown> =>
    new Set(
      sink
        .filter((m) => m.method === "notifications/progress")
        .map((m) => (m.params as { progressToken: unknown }).progressToken),
    );
  assert.deepEqual([...tokens(sinkA)], ["tok-a"], "sink A only carries token a's progress");
  assert.deepEqual([...tokens(sinkB)], ["tok-b"], "sink B only carries token b's progress");
  assert.equal((sinkA.find((m) => m.id === 1)!.result as { content: [{ text: string }] }).content[0].text, "done a");
  assert.equal((sinkB.find((m) => m.id === 2)!.result as { content: [{ text: string }] }).content[0].text, "done b");
});
