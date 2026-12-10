import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { connect, type Socket } from "node:net";
import type { IncomingMessage, Server } from "node:http";
import { closeSync, createReadStream, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync, type ReadStream } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpServer, listen, readBody } from "./server";
import { ServeHandler } from "./handler";
import { removeRunDir } from "./run-store";
import { writeChainKey } from "../../runtime";
import { CHAIN_GENESIS, chainHmac, RuntimeEventEmitter } from "../../runtime/testing";
import type { McpToolSpec } from "../shared/mcp-tools";
import type { DefCallResult } from "../shared/workflow-call";
import type { AuthResult, Authenticator, Capability, Principal } from "./auth";

const NOARG_TOOL: McpToolSpec = {
  name: "ping",
  def: "ping",
  description: "Pings.",
  params: [],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

const ARG_TOOL: McpToolSpec = {
  name: "echo",
  def: "echo",
  description: "Echoes one string.",
  params: ["text"],
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
};

// The cross-origin / Host guard validates the request Host against the bound
// port, but the handler is built before `listen` resolves the port — so each
// handler carries a mutable port box that `listenAndBind` fills in afterward.
const boundPorts = new WeakMap<ServeHandler, { port: number }>();

function makeHandler(callTool: () => Promise<DefCallResult>, tools: McpToolSpec[] = [NOARG_TOOL]): ServeHandler {
  let n = 0;
  const portBox = { port: 0 };
  const handler = new ServeHandler({
    version: "0.0.0-test",
    serverTitle: "jaiph — test.jh",
    getTools: () => tools,
    callTool,
    maxConcurrent: 4,
    now: () => "2026-07-24T00:00:00.000Z",
    newRunId: () => `run-${n++}`,
    getBoundPort: () => portBox.port,
  });
  boundPorts.set(handler, portBox);
  return handler;
}

/** Bind a loopback socket and teach the handler its real port for the Host guard. */
async function listenAndBind(server: Server, handler: ServeHandler): Promise<number> {
  const port = await listen(server, "127.0.0.1", 0);
  const box = boundPorts.get(handler);
  if (box) box.port = port;
  return port;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(10);
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((r) => {
    server.close(() => r());
    // fetch keeps idle keep-alive connections; sever them so close() resolves.
    server.closeAllConnections();
  });
}

// === readBody settlement ===

test("readBody settles promptly when a request closes before end", async () => {
  const req = new EventEmitter() as unknown as IncomingMessage;
  const pending = readBody(req);
  (req as unknown as EventEmitter).emit("data", Buffer.from('{"partial":'));
  (req as unknown as EventEmitter).emit("close");
  const result = await Promise.race([pending, delay(500).then(() => "still-pending" as const)]);
  assert.notEqual(result, "still-pending", "readBody must settle on premature close, not hang");
  assert.deepEqual(result, { body: "", tooLarge: false, aborted: true });
});

test("readBody still resolves a complete body, with close after end being a no-op", async () => {
  const req = new EventEmitter() as unknown as IncomingMessage;
  const pending = readBody(req);
  const emitter = req as unknown as EventEmitter;
  emitter.emit("data", Buffer.from('{"a":'));
  emitter.emit("data", Buffer.from("1}"));
  emitter.emit("end");
  emitter.emit("close");
  assert.deepEqual(await pending, { body: '{"a":1}', tooLarge: false, aborted: false });
});

// === destroying a request mid-upload ===

test("destroying a request mid-upload occupies no run slot and the server keeps serving", async () => {
  let calls = 0;
  const handler = makeHandler(async () => {
    calls += 1;
    return { text: "ok", isError: false, exitStatus: 0 };
  });
  const server = createHttpServer(handler, () => {});
  const port = await listenAndBind(server, handler);
  try {
    const socket: Socket = connect(port, "127.0.0.1");
    await new Promise<void>((r) => socket.on("connect", () => r()));
    // Declare a bigger body than we send, then vanish mid-upload.
    socket.write(
      "POST /ping HTTP/1.1\r\n" +
        "host: localhost\r\n" +
        "content-type: application/json\r\n" +
        "content-length: 64\r\n" +
        "\r\n" +
        '{"half":',
    );
    await delay(50);
    socket.destroy();
    await delay(100);
    assert.equal(handler.inFlight(), 0, "the aborted request holds no run slot");
    assert.equal(calls, 0, "the aborted request never started a workflow");
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(res.status, 200, "the server still answers after the aborted upload");
  } finally {
    await closeServer(server);
  }
});

// === argument values the OS cannot pass in argv are rejected before any spawn ===

test("POST /{def}: an argument with a NUL byte is 400 E_BAD_ARGS and never spawns a run", async () => {
  let calls = 0;
  const handler = makeHandler(async () => {
    calls += 1;
    return { text: "ok", isError: false, exitStatus: 0 };
  }, [ARG_TOOL]);
  const server = createHttpServer(handler, () => {});
  const port = await listenAndBind(server, handler);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/echo?wait=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "a\u0000b" }),
    });
    assert.equal(res.status, 400, "a NUL argument is a 400, not a started run");
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "E_BAD_ARGS");
    // Rejected before `launchHostRun`, so no run was spawned and no temp file written.
    assert.equal(calls, 0, "the rejected request never started a workflow");
  } finally {
    await closeServer(server);
  }
});

test("POST /{def}: an argument over the per-argument byte limit is 400 E_BAD_ARGS", async () => {
  let calls = 0;
  const handler = makeHandler(async () => {
    calls += 1;
    return { text: "ok", isError: false, exitStatus: 0 };
  }, [ARG_TOOL]);
  const server = createHttpServer(handler, () => {});
  const port = await listenAndBind(server, handler);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/echo?wait=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "a".repeat(64 * 1024 + 1) }),
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "E_BAD_ARGS");
    assert.equal(calls, 0, "the rejected request never started a workflow");
  } finally {
    await closeServer(server);
  }
});

// === artifact streaming through a real socket ===

/** A finished run whose run_dir points at a temp dir with one published artifact. */
async function serveArtifact(payloadPath: string, payload: Buffer | null): Promise<{
  server: Server;
  port: number;
  runId: string;
  runDir: string;
}> {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-srv-art-"));
  mkdirSync(join(runDir, "artifacts"), { recursive: true });
  writeFileSync(join(runDir, "run_summary.jsonl"), "");
  if (payload !== null) writeFileSync(join(runDir, "artifacts", payloadPath), payload);
  const handler = makeHandler(async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }));
  const server = createHttpServer(handler, () => {});
  const port = await listenAndBind(server, handler);
  const res = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, { method: "POST", headers: { "content-type": "application/json" } });
  const runId = ((await res.json()) as { run_id: string }).run_id;
  return { server, port, runId, runDir };
}

// Finding H-3: the events endpoint must not stream a run whose keyed journal
// chain fails verification.
test("GET /runs/{id}/events hard-fails (409) on a tampered journal, streams a clean one", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-srv-events-"));
  try {
    // A journal with no valid keyed chain, plus a persisted key → verifiable.
    writeFileSync(join(runDir, "run_summary.jsonl"), '{"type":"RUN_START","prev_hash":"deadbeef"}\n');
    writeChainKey(runDir, "k".repeat(64));
    const handler = makeHandler(async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }));
    const server = createHttpServer(handler, () => {});
    const port = await listenAndBind(server, handler);
    try {
      const create = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, { method: "POST", headers: { "content-type": "application/json" } });
      const runId = ((await create.json()) as { run_id: string }).run_id;

      const tampered = await fetch(`http://127.0.0.1:${port}/runs/${runId}/events`);
      assert.equal(tampered.status, 409, "a tampered journal is rejected, not served");
      assert.equal(((await tampered.json()) as { error: { code: string } }).error.code, "E_TAMPERED");

      // Replace with a journal that verifies under the same key: a COMPLETE
      // terminal chain (keyed genesis for line 1, then a RUN_END whose
      // prev_hash links to it). A keyed run is only persisted once terminal, so
      // the verify boundary requires the RUN_END marker (finding L-3).
      const l0 = JSON.stringify({ type: "RUN_START", prev_hash: chainHmac("k".repeat(64), CHAIN_GENESIS) });
      const l1 = JSON.stringify({ type: "RUN_END", prev_hash: chainHmac("k".repeat(64), l0) });
      writeFileSync(join(runDir, "run_summary.jsonl"), `${l0}\n${l1}\n`);
      const clean = await fetch(`http://127.0.0.1:${port}/runs/${runId}/events`);
      assert.equal(clean.status, 200, "a verifying journal streams normally");
      assert.match(clean.headers.get("content-type") ?? "", /application\/x-ndjson/);
    } finally {
      await closeServer(server);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

// The SSE mode must verify the same keyed chain the snapshot does: an
// already-terminal run whose journal is tampered is rejected with 409 before a
// byte is streamed, never served as a 200 event stream with the forged line.
test("GET /runs/{id}/events (SSE) hard-fails (409) on a tampered terminal journal", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-srv-events-sse-"));
  try {
    writeFileSync(join(runDir, "run_summary.jsonl"), '{"type":"RUN_START","prev_hash":"deadbeef"}\n');
    writeChainKey(runDir, "k".repeat(64));
    const handler = makeHandler(async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }));
    const server = createHttpServer(handler, () => {});
    const port = await listenAndBind(server, handler);
    try {
      const create = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, { method: "POST", headers: { "content-type": "application/json" } });
      const runId = ((await create.json()) as { run_id: string }).run_id;

      const res = await fetch(`http://127.0.0.1:${port}/runs/${runId}/events`, { headers: { accept: "text/event-stream" } });
      assert.equal(res.status, 409, "a tampered journal is rejected in SSE mode too, not streamed");
      assert.doesNotMatch(res.headers.get("content-type") ?? "", /text\/event-stream/, "no SSE stream is opened");
      const body = await res.text();
      assert.equal((JSON.parse(body) as { error: { code: string } }).error.code, "E_TAMPERED");
      // The body is the error envelope, not a stream: no replayed journal line.
      assert.ok(!body.includes('"type":"RUN_START"'), "no journal event frame leaks");
      assert.ok(!body.includes("data: "), "no SSE data frame leaks");
    } finally {
      await closeServer(server);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

// AC4 (Broaden credential redaction): a newly-detected credential — a key the
// original four-suffix rule missed — is served as [REDACTED] on the /events
// path. The journal is written through the real RuntimeEventEmitter so this
// exercises the production redaction boundary end-to-end, not a hand-built line.
test("GET /runs/{id}/events serves a newly-detected credential as [REDACTED]", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-srv-redact-"));
  const secret = "sk_live_super_secret_value_123";
  const prevSummaryFile = process.env.JAIPH_RUN_SUMMARY_FILE;
  try {
    process.env.JAIPH_RUN_SUMMARY_FILE = join(runDir, "run_summary.jsonl");
    const emitter = new RuntimeEventEmitter({
      runId: "run-redact",
      runDir,
      // STRIPE_SECRET_KEY ends in _KEY, not one of the original four suffixes.
      env: { STRIPE_SECRET_KEY: secret },
      getFrameStack: () => [],
      getAsyncIndices: () => [],
      suppressLiveEvents: true,
    });
    emitter.emitStep({ type: "STEP_END", out_content: `token leaked: ${secret}`, err_content: "" });

    const handler = makeHandler(async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }));
    const server = createHttpServer(handler, () => {});
    const port = await listenAndBind(server, handler);
    try {
      const create = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, { method: "POST", headers: { "content-type": "application/json" } });
      const runId = ((await create.json()) as { run_id: string }).run_id;
      const res = await fetch(`http://127.0.0.1:${port}/runs/${runId}/events`);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.ok(!body.includes(secret), "the secret must not appear in the served journal");
      assert.match(body, /\[REDACTED\]/, "the redaction marker must be present on the /events path");
    } finally {
      await closeServer(server);
    }
  } finally {
    if (prevSummaryFile === undefined) delete process.env.JAIPH_RUN_SUMMARY_FILE;
    else process.env.JAIPH_RUN_SUMMARY_FILE = prevSummaryFile;
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("an artifact download round-trips byte-identically through a real socket with content-length", async () => {
  // A deterministic non-trivial payload, bigger than one stream chunk.
  const payload = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;
  const { server, port, runId, runDir } = await serveArtifact("blob.bin", payload);
  try {
    const dl = await fetch(`http://127.0.0.1:${port}/runs/${runId}/artifacts/blob.bin`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get("content-length"), String(payload.length));
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), payload, "streamed bytes match the artifact");
  } finally {
    await closeServer(server);
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("disconnecting the client mid-download destroys the artifact file stream", async () => {
  // A sparse file far larger than the socket buffers, so a non-reading client
  // stalls the transfer on backpressure instead of letting it complete.
  const { server, port, runId, runDir } = await serveArtifact("big.bin", null);
  const bigPath = join(runDir, "artifacts", "big.bin");
  const fd = openSync(bigPath, "w");
  ftruncateSync(fd, 256 * 1024 * 1024);
  closeSync(fd);
  // Patch the live CJS module object (what the compiled server reads at call
  // time) — the tsc `import *` namespace copy is getter-only.
  const fsAny = createRequire(__filename)("node:fs") as Record<string, unknown>;
  const origCreateReadStream = createReadStream;
  const created: ReadStream[] = [];
  try {
    fsAny.createReadStream = (...args: unknown[]): ReadStream => {
      const stream = (origCreateReadStream as (...a: unknown[]) => ReadStream)(...args);
      // The artifact download streams from an already-open descriptor (opened
      // once, O_NOFOLLOW), not by path — detect it by the `fd` option.
      const opts = args[1];
      if (opts && typeof opts === "object" && "fd" in opts) created.push(stream);
      return stream;
    };
    const socket: Socket = connect(port, "127.0.0.1");
    await new Promise<void>((r) => socket.on("connect", () => r()));
    // Never read the response: kernel + stream buffers fill and backpressure
    // pauses the file stream mid-transfer.
    socket.pause();
    socket.write(`GET /runs/${runId}/artifacts/big.bin HTTP/1.1\r\nhost: localhost:${port}\r\n\r\n`);
    await waitFor(() => created.length === 1, "the artifact file stream to open");
    assert.equal(created[0].destroyed, false, "the stalled stream stays open while the client is connected");
    socket.destroy();
    await waitFor(() => created[0].destroyed, "the file stream to be destroyed");
    assert.ok(created[0].destroyed, "client disconnect closes the file stream");
  } finally {
    fsAny.createReadStream = origCreateReadStream;
    await closeServer(server);
    rmSync(runDir, { recursive: true, force: true });
  }
});

// === DELETE /runs/{id} through a real socket ===

/** An OIDC-style authenticator mapping a bearer token to a non-owns-all principal. */
function fakeOidc(tokenToSubject: Record<string, string>): Authenticator {
  const caps = new Set<Capability>(["invoke", "inspect", "cancel"]);
  return {
    enabled: true,
    mode: "oidc",
    authenticate: async (header: string | undefined): Promise<AuthResult> => {
      const token = (header ?? "").replace(/^Bearer\s+/i, "").trim();
      const subject = tokenToSubject[token];
      if (!subject) return { ok: false, status: 401, code: "E_UNAUTHORIZED", message: "bad token" };
      const principal: Principal = { subject, capabilities: caps, ownsAllRuns: false };
      return { ok: true, principal };
    },
  };
}

/**
 * A serve handler whose runs live under `runsRoot`, wired to the real
 * `removeRunDir` so DELETE actually removes directories. By default each run
 * gets a fresh dir under the root; pass `callTool` to pin a specific run dir.
 */
async function startDeleteServer(opts: {
  runsRoot: string;
  callTool?: () => Promise<DefCallResult>;
  resolveRunDir?: () => string | null;
  authenticator?: Authenticator;
}): Promise<{ server: Server; port: number }> {
  let n = 0;
  const portBox = { port: 0 };
  const callTool =
    opts.callTool ??
    (async (): Promise<DefCallResult> => {
      const d = mkdtempSync(join(opts.runsRoot, "run-"));
      writeFileSync(join(d, "run_summary.jsonl"), "");
      return { text: "ok", isError: false, exitStatus: 0, runDir: d };
    });
  const handler = new ServeHandler({
    version: "0.0.0-test",
    serverTitle: "jaiph — test.jh",
    getTools: () => [NOARG_TOOL],
    callTool,
    maxConcurrent: 4,
    now: () => "2026-07-24T00:00:00.000Z",
    newRunId: () => `run-${n++}`,
    getBoundPort: () => portBox.port,
    authenticator: opts.authenticator,
    resolveRunDir: opts.resolveRunDir,
    removeRunDir: (dir) => removeRunDir(opts.runsRoot, dir),
  });
  const server = createHttpServer(handler, () => {});
  const port = await listen(server, "127.0.0.1", 0);
  portBox.port = port;
  return { server, port };
}

const JSON_POST = { method: "POST", headers: { "content-type": "application/json" } } as const;

test("DELETE /runs/{id} on a finished run is 204, removes its directory, and a later GET is 404", async () => {
  const runsRoot = mkdtempSync(join(tmpdir(), "jaiph-srv-del-"));
  const runDir = join(runsRoot, "2026-07-24", "00-00-00-ping");
  mkdirSync(join(runDir, "artifacts"), { recursive: true });
  writeFileSync(join(runDir, "run_summary.jsonl"), "");
  writeFileSync(join(runDir, "artifacts", "out.txt"), "data");
  const { server, port } = await startDeleteServer({
    runsRoot,
    callTool: async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }),
  });
  try {
    const create = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, JSON_POST);
    const runId = ((await create.json()) as { run_id: string }).run_id;
    assert.equal(existsSync(runDir), true, "the run dir exists before delete");

    const del = await fetch(`http://127.0.0.1:${port}/runs/${runId}`, { method: "DELETE" });
    assert.equal(del.status, 204, "delete answers 204");
    assert.equal(await del.text(), "", "a 204 carries no body");
    assert.equal(existsSync(runDir), false, "the run directory is removed from disk");

    const get = await fetch(`http://127.0.0.1:${port}/runs/${runId}`);
    assert.equal(get.status, 404, "the deleted run is now unknown");
  } finally {
    await closeServer(server);
    rmSync(runsRoot, { recursive: true, force: true });
  }
});

test("DELETE /runs/{id} on a running run is 409 E_RUN_ACTIVE and removes nothing", async () => {
  const runsRoot = mkdtempSync(join(tmpdir(), "jaiph-srv-del-"));
  const runDir = join(runsRoot, "2026-07-24", "00-00-00-ping");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "run_summary.jsonl"), "");
  let release!: (v: DefCallResult) => void;
  const gate = new Promise<DefCallResult>((r) => (release = r));
  const { server, port } = await startDeleteServer({
    runsRoot,
    callTool: () => gate,
    resolveRunDir: () => runDir,
  });
  try {
    // Async create (202): the run stays running until the gate resolves.
    const create = await fetch(`http://127.0.0.1:${port}/ping`, JSON_POST);
    const runId = ((await create.json()) as { run_id: string }).run_id;

    const del = await fetch(`http://127.0.0.1:${port}/runs/${runId}`, { method: "DELETE" });
    assert.equal(del.status, 409, "a running run cannot be deleted");
    assert.equal(((await del.json()) as { error: { code: string } }).error.code, "E_RUN_ACTIVE");
    assert.equal(existsSync(runDir), true, "the run dir is untouched");

    const get = await fetch(`http://127.0.0.1:${port}/runs/${runId}`);
    assert.equal(get.status, 200, "the run is still there, still running");
  } finally {
    release({ text: "", isError: false, exitStatus: 0, runDir });
    await closeServer(server);
    rmSync(runsRoot, { recursive: true, force: true });
  }
});

test("DELETE frees the idempotency key: reusing it after delete starts a new run", async () => {
  const runsRoot = mkdtempSync(join(tmpdir(), "jaiph-srv-del-"));
  const { server, port } = await startDeleteServer({ runsRoot });
  const key = "idem-123";
  const withKey = { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key } };
  try {
    const first = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, withKey);
    const firstId = ((await first.json()) as { run_id: string }).run_id;

    const replay = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, withKey);
    assert.equal(((await replay.json()) as { run_id: string }).run_id, firstId, "the key replays the run while it exists");

    const del = await fetch(`http://127.0.0.1:${port}/runs/${firstId}`, { method: "DELETE" });
    assert.equal(del.status, 204);

    const again = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, withKey);
    const againId = ((await again.json()) as { run_id: string }).run_id;
    assert.notEqual(againId, firstId, "the key is free after delete: a brand-new run starts");
  } finally {
    await closeServer(server);
    rmSync(runsRoot, { recursive: true, force: true });
  }
});

test("DELETE /runs/{id} enforces OIDC ownership: a non-owner is 404 and removes nothing", async () => {
  const runsRoot = mkdtempSync(join(tmpdir(), "jaiph-srv-del-"));
  const { server, port } = await startDeleteServer({
    runsRoot,
    authenticator: fakeOidc({ owner: "alice", intruder: "bob" }),
  });
  try {
    const create = await fetch(`http://127.0.0.1:${port}/ping?wait=true`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer owner" },
    });
    const run = (await create.json()) as { run_id: string; run_dir: string };
    assert.equal(existsSync(run.run_dir), true, "the owner's run dir exists");

    // Another principal (bob) holds `cancel` but does not own the run → 404, no removal.
    const intruder = await fetch(`http://127.0.0.1:${port}/runs/${run.run_id}`, {
      method: "DELETE",
      headers: { authorization: "Bearer intruder" },
    });
    assert.equal(intruder.status, 404, "a non-owner cannot see or delete the run");
    assert.equal(existsSync(run.run_dir), true, "nothing is removed for a non-owner");

    // The owner can delete it.
    const owner = await fetch(`http://127.0.0.1:${port}/runs/${run.run_id}`, {
      method: "DELETE",
      headers: { authorization: "Bearer owner" },
    });
    assert.equal(owner.status, 204, "the owner deletes its own run");
    assert.equal(existsSync(run.run_dir), false, "the owner's run dir is removed");
  } finally {
    await closeServer(server);
    rmSync(runsRoot, { recursive: true, force: true });
  }
});

// === POST /mcp: tools/list authorizes on the same parsed message the engine runs ===

/** An OIDC-style authenticator granting exactly `caps` to the bearer token `"tok"`. */
function oidcWithCaps(caps: Capability[]): Authenticator {
  const set = new Set<Capability>(caps);
  return {
    enabled: true,
    mode: "oidc",
    authenticate: async (header: string | undefined): Promise<AuthResult> => {
      const token = (header ?? "").replace(/^Bearer\s+/i, "").trim();
      if (token !== "tok") return { ok: false, status: 401, code: "E_UNAUTHORIZED", message: "bad token" };
      const principal: Principal = { subject: "alice", capabilities: set, ownsAllRuns: false };
      return { ok: true, principal };
    },
  };
}

/** A serve handler exposing one tool (`ping`), authenticating via `oidcWithCaps`. */
async function startMcpServer(caps: Capability[]): Promise<{ server: Server; port: number }> {
  let n = 0;
  const portBox = { port: 0 };
  const handler = new ServeHandler({
    version: "0.0.0-test",
    serverTitle: "jaiph — test.jh",
    getTools: () => [NOARG_TOOL],
    callTool: async (): Promise<DefCallResult> => ({ text: "ok", isError: false, exitStatus: 0, runDir: "" }),
    maxConcurrent: 4,
    now: () => "2026-07-24T00:00:00.000Z",
    newRunId: () => `run-${n++}`,
    getBoundPort: () => portBox.port,
    authenticator: oidcWithCaps(caps),
  });
  const server = createHttpServer(handler, () => {});
  const port = await listen(server, "127.0.0.1", 0);
  portBox.port = port;
  return { server, port };
}

type McpReply = { result?: { tools?: Array<{ name: string }> }; error?: { code: number; message: string } };

const MCP_LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

async function postMcp(port: number, body: string): Promise<{ status: number; json: McpReply }> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer tok" },
    body,
  });
  return { status: res.status, json: (await res.json()) as McpReply };
}

// A body padded with a byte that `JSON.parse` rejects but `String.trim()` strips
// (U+FEFF BOM, U+00A0 NBSP) must authorize on the SAME trimmed message the engine
// runs — never slip the untrimmed parse past the gate and still list the tools.
for (const [label, body] of [
  ["a U+FEFF prefix", "﻿" + MCP_LIST],
  ["a U+00A0 suffix", MCP_LIST + " "],
] as const) {
  test(`POST /mcp: tools/list with ${label} never leaks the tool list to a principal without inspect`, async () => {
    const { server, port } = await startMcpServer(["invoke", "cancel"]);
    try {
      const { status, json } = await postMcp(port, body);
      assert.equal(status, 200, "the response is a JSON-RPC envelope");
      assert.equal(json.result?.tools, undefined, "no tool list leaks to an unauthorized principal");
      assert.ok(json.error, "an error is returned");
      assert.ok(
        json.error?.code === -32003 || json.error?.code === -32700,
        `expected -32003 or a parse error, got ${json.error?.code}`,
      );
    } finally {
      await closeServer(server);
    }
  });
}

test("POST /mcp: tools/list with a BOM-prefixed body still returns the list to a principal with inspect", async () => {
  const { server, port } = await startMcpServer(["inspect"]);
  try {
    const { status, json } = await postMcp(port, "﻿" + MCP_LIST);
    assert.equal(status, 200, "the response is a JSON-RPC envelope");
    assert.equal(json.error, undefined, "an authorized caller gets no error");
    assert.deepEqual(
      (json.result?.tools ?? []).map((t) => t.name),
      ["ping"],
      "trim still admits the allowed caller's BOM-prefixed body",
    );
  } finally {
    await closeServer(server);
  }
});
