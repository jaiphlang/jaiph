import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServeHandler, type RunRecord, type ServeRequest, type ServeResponse } from "./handler";
import { hashArgs } from "./run-store";
import { createAuthenticator, principalSubject } from "./auth";
import type { Authenticator, Capability, Principal } from "./auth";
import type { StreamTarget } from "./runfiles";
import type { McpToolSpec } from "../shared/mcp-tools";
import type { DefCallResult, DefCallContext } from "../shared/workflow-call";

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

const NOARG_TOOL: McpToolSpec = {
  name: "ping",
  def: "ping",
  description: "Pings.",
  params: [],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

const POINT_RECORD = {
  type: "object",
  properties: { x: { type: "number" } },
  required: ["x"],
  additionalProperties: false,
} as const;

/** A def with a typed record parameter and a definite record return. */
const POINT_TOOL: McpToolSpec = {
  name: "point",
  def: "point",
  description: "Makes a point.",
  params: ["p"],
  inputSchema: { type: "object", properties: { p: { ...POINT_RECORD } }, required: ["p"], additionalProperties: false },
  paramTypes: { p: { kind: "record", fields: [{ name: "x", optional: false, type: { kind: "scalar", type: "number" } }] } },
  outputSchema: { ...POINT_RECORD },
};

type CallTool = (
  spec: McpToolSpec,
  args: Record<string, string>,
  runId: string,
  ctx: DefCallContext,
) => Promise<DefCallResult>;

function makeHandler(overrides?: {
  callTool?: CallTool;
  tools?: McpToolSpec[];
  token?: string;
  maxConcurrent?: number;
  retainRuns?: number;
  retainAgeSec?: number;
  now?: () => string;
  resolveRunDir?: (record: RunRecord) => string | null;
  ssePollMs?: number;
  maxArtifactBytes?: number;
  initialRuns?: RunRecord[];
  persistRun?: (record: RunRecord) => void;
  authenticator?: Authenticator;
  exposeDocs?: boolean;
  log?: (line: string) => void;
  boundHost?: string;
  getBoundPort?: () => number;
  allowedOrigins?: string[];
  allowedHosts?: string[];
}): ServeHandler {
  let n = 0;
  return new ServeHandler({
    version: "0.0.0-test",
    serverTitle: "jaiph — test.jh",
    getTools: () => overrides?.tools ?? [BUILD_TOOL],
    callTool: overrides?.callTool ?? (async () => ({ text: "done", isError: false, exitStatus: 0 })),
    token: overrides?.token,
    authenticator: overrides?.authenticator,
    exposeDocs: overrides?.exposeDocs,
    log: overrides?.log,
    // Loopback bind on a fixed port so the cross-origin / Host guard has a
    // concrete own-origin to validate against in tests.
    boundHost: overrides?.boundHost ?? "127.0.0.1",
    getBoundPort: overrides?.getBoundPort ?? (() => 5247),
    allowedOrigins: overrides?.allowedOrigins,
    allowedHosts: overrides?.allowedHosts,
    maxConcurrent: overrides?.maxConcurrent ?? 4,
    retainRuns: overrides?.retainRuns,
    retainAgeSec: overrides?.retainAgeSec,
    now: overrides?.now ?? (() => "2026-07-24T00:00:00.000Z"),
    newRunId: () => `run-${n++}`,
    resolveRunDir: overrides?.resolveRunDir,
    ssePollMs: overrides?.ssePollMs,
    maxArtifactBytes: overrides?.maxArtifactBytes,
    initialRuns: overrides?.initialRuns,
    persistRun: overrides?.persistRun,
  });
}

function req(
  method: string,
  path: string,
  opts?: { headers?: Record<string, string>; body?: string; bodyTooLarge?: boolean; noJsonDefault?: boolean },
): ServeRequest {
  const url = new URL(path, "http://x");
  const headers = { ...(opts?.headers ?? {}) };
  // Run-initiating POSTs now require application/json; default it here so the
  // many invoke/cancel fixtures keep their behaviour, while the content-type
  // negatives opt out with `noJsonDefault` or set the header explicitly.
  if (method === "POST" && headers["content-type"] === undefined && !opts?.noJsonDefault) {
    headers["content-type"] = "application/json";
  }
  return {
    method,
    path: url.pathname,
    query: url.searchParams,
    headers,
    body: opts?.body ?? "",
    bodyTooLarge: opts?.bodyTooLarge,
  };
}

function bodyJson(res: ServeResponse): any {
  return JSON.parse(res.body);
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

// === routing / unauthenticated surface ===

test("GET / redirects to /docs", async () => {
  const res = await makeHandler().handleRequest(req("GET", "/"));
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, "/docs");
});

test("GET /healthz reports status, version, tools, in_flight (unauthenticated)", async () => {
  const res = await makeHandler({ token: "secret" }).handleRequest(req("GET", "/healthz"));
  assert.equal(res.status, 200);
  const body = bodyJson(res);
  assert.equal(body.status, "ok");
  assert.equal(body.version, "0.0.0-test");
  assert.equal(body.tools, 1);
  assert.equal(body.in_flight, 0);
});

test("GET /openapi.json and /docs answer 200 unauthenticated even with a token set", async () => {
  const h = makeHandler({ token: "secret" });
  const openapi = await h.handleRequest(req("GET", "/openapi.json"));
  assert.equal(openapi.status, 200);
  assert.equal(bodyJson(openapi).openapi, "3.1.0");
  const docs = await h.handleRequest(req("GET", "/docs"));
  assert.equal(docs.status, 200);
  assert.match(docs.headers["content-type"], /text\/html/);
});

test("GET /docs serves self-hosted Swagger UI assets from same-origin paths (no CDN)", async () => {
  const h = makeHandler();
  const docs = await h.handleRequest(req("GET", "/docs"));
  assert.equal(docs.status, 200);
  assert.ok(!docs.body.includes("cdn.jsdelivr.net"), "no third-party CDN in /docs HTML");

  const js = await h.handleRequest(req("GET", "/docs/swagger-ui-bundle.js"));
  assert.equal(js.status, 200);
  assert.match(js.headers["content-type"], /javascript/);
  assert.match(js.body, /SwaggerUIBundle/);

  const css = await h.handleRequest(req("GET", "/docs/swagger-ui.css"));
  assert.equal(css.status, 200);
  assert.match(css.headers["content-type"], /text\/css/);
  assert.match(css.body, /\.swagger-ui/);
});

test("/docs, the Swagger UI assets, and /openapi.json refuse framing and sniffing", async () => {
  const h = makeHandler();
  for (const path of ["/docs", "/docs/swagger-ui-bundle.js", "/docs/swagger-ui.css", "/openapi.json"]) {
    const res = await h.handleRequest(req("GET", path));
    assert.equal(res.status, 200, path);
    assert.equal(res.headers["content-security-policy"], "frame-ancestors 'none'", path);
    assert.equal(res.headers["x-frame-options"], "DENY", path);
    assert.equal(res.headers["x-content-type-options"], "nosniff", path);
  }
  // Other routes are unchanged.
  const health = await h.handleRequest(req("GET", "/healthz"));
  assert.equal(health.headers["x-frame-options"], undefined);
  assert.equal(health.headers["content-security-policy"], undefined);
});

test("JAIPH_SERVE_EXPOSE_DOCS=false 404s /docs, /openapi.json, and the embedded assets", async () => {
  const h = makeHandler({ exposeDocs: false });
  for (const path of ["/docs", "/openapi.json", "/docs/swagger-ui-bundle.js", "/docs/swagger-ui.css"]) {
    const res = await h.handleRequest(req("GET", path));
    assert.equal(res.status, 404, `${path} is hidden when docs are not exposed`);
    assert.equal(bodyJson(res).error.code, "E_NOT_FOUND");
  }
});

test("GET /usage is a 404: jaiph serve has no usage route", async () => {
  const res = await makeHandler().handleRequest(req("GET", "/usage"));
  assert.equal(res.status, 404);
  assert.equal(bodyJson(res).error.code, "E_NOT_FOUND");
});

test("a def named usage is served at POST /usage", async () => {
  const usageTool: McpToolSpec = { ...NOARG_TOOL, name: "usage", def: "usage" };
  let called = "";
  const h = makeHandler({
    tools: [usageTool],
    callTool: async (spec) => {
      called = spec.def;
      return { text: "served", isError: false, exitStatus: 0 };
    },
  });
  const res = await h.handleRequest(req("POST", "/usage?wait=true", { body: "{}" }));
  assert.equal(res.status, 200);
  assert.equal(called, "usage");
});

test("wrong method on a known path is 405", async () => {
  const res = await makeHandler().handleRequest(req("POST", "/healthz"));
  assert.equal(res.status, 405);
  assert.equal(bodyJson(res).error.code, "E_METHOD_NOT_ALLOWED");
});

// === cross-origin / Host / content-type guard ===
//
// A web page on another origin must not be able to start a run or read runs via
// a no-preflight fetch, and a DNS-rebinding name must not pass the Host check.
// Same-origin, allowlisted, and header-less (curl / MCP) requests keep working.

test("cross-origin: Origin https://evil.example on /mcp is 403", async () => {
  const h = makeHandler();
  const res = await h.handleRequest(
    mcpPost(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build", arguments: { target: "x" } } },
      { origin: "https://evil.example" },
    ),
  );
  assert.equal(res.status, 403);
  assert.equal(bodyJson(res).error.code, "E_FORBIDDEN_ORIGIN");
});

test("cross-origin: Origin https://evil.example on POST /{name} is 403 and spawns nothing", async () => {
  let started = 0;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async () => {
      started += 1;
      return { text: "x", isError: false, exitStatus: 0 };
    },
  });
  const res = await h.handleRequest(req("POST", "/ping?wait=true", { headers: { origin: "https://evil.example" } }));
  assert.equal(res.status, 403);
  assert.equal(bodyJson(res).error.code, "E_FORBIDDEN_ORIGIN");
  assert.equal(started, 0, "a cross-origin invoke never reaches the executor");
});

test("cross-origin: an allowlisted Origin passes", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], allowedOrigins: ["https://app.example"] });
  const res = await h.handleRequest(req("POST", "/ping?wait=true", { headers: { origin: "https://app.example" } }));
  assert.equal(res.status, 200);
  assert.equal(bodyJson(res).status, "succeeded");
});

test("cross-origin: the server's own origin (same-origin) passes", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL] });
  for (const origin of ["http://localhost:5247", "http://127.0.0.1:5247", "http://[::1]:5247"]) {
    const res = await h.handleRequest(req("POST", "/ping?wait=true", { headers: { origin } }));
    assert.equal(res.status, 200, `same-origin ${origin} passes`);
  }
});

test("cross-origin: no Origin header passes (curl, MCP clients)", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL] });
  const res = await h.handleRequest(req("POST", "/ping?wait=true"));
  assert.equal(res.status, 200);
});

test("host: a wrong Host on a loopback bind is 403", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL] });
  const res = await h.handleRequest(req("POST", "/ping?wait=true", { headers: { host: "evil.example:5247" } }));
  assert.equal(res.status, 403);
  assert.equal(bodyJson(res).error.code, "E_FORBIDDEN_HOST");
});

test("host: loopback authorities with the bound port pass", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL] });
  for (const host of ["localhost:5247", "127.0.0.1:5247", "[::1]:5247"]) {
    const res = await h.handleRequest(req("POST", "/ping?wait=true", { headers: { host } }));
    assert.equal(res.status, 200, `Host ${host} passes`);
  }
});

test("host: on a non-loopback bind the check is skipped unless JAIPH_SERVE_ALLOWED_HOSTS is set", async () => {
  const open = makeHandler({ tools: [NOARG_TOOL], boundHost: "0.0.0.0", getBoundPort: () => 8080 });
  assert.equal((await open.handleRequest(req("POST", "/ping?wait=true", { headers: { host: "anything.example" } }))).status, 200);

  const gated = makeHandler({ tools: [NOARG_TOOL], boundHost: "0.0.0.0", getBoundPort: () => 8080, allowedHosts: ["api.example:8080"] });
  assert.equal((await gated.handleRequest(req("POST", "/ping?wait=true", { headers: { host: "api.example:8080" } }))).status, 200);
  const bad = await gated.handleRequest(req("POST", "/ping?wait=true", { headers: { host: "evil.example:8080" } }));
  assert.equal(bad.status, 403);
  assert.equal(bodyJson(bad).error.code, "E_FORBIDDEN_HOST");
});

test("content-type: text/plain on /mcp is 415", async () => {
  const h = makeHandler();
  const res = await h.handleRequest(
    req("POST", "/mcp", {
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
    }),
  );
  assert.equal(res.status, 415);
  assert.equal(bodyJson(res).error.code, "E_UNSUPPORTED_MEDIA_TYPE");
});

test("content-type: a bodyless POST /{name} without a JSON content type is 415 and spawns nothing", async () => {
  let started = 0;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async () => {
      started += 1;
      return { text: "x", isError: false, exitStatus: 0 };
    },
  });
  const res = await h.handleRequest(req("POST", "/ping?wait=true", { noJsonDefault: true }));
  assert.equal(res.status, 415);
  assert.equal(bodyJson(res).error.code, "E_UNSUPPORTED_MEDIA_TYPE");
  assert.equal(started, 0, "a bodyless invoke with no content type never reaches the executor");
});

// === auth matrix (token set) ===

test("auth matrix: REST paths require the bearer token when JAIPH_SERVE_TOKEN is set", async () => {
  const h = makeHandler({ token: "secret" });
  const none = await h.handleRequest(req("GET", "/defs"));
  assert.equal(none.status, 401);
  assert.equal(bodyJson(none).error.code, "E_UNAUTHORIZED");

  const wrong = await h.handleRequest(req("GET", "/defs", { headers: { authorization: "Bearer nope" } }));
  assert.equal(wrong.status, 401);

  const right = await h.handleRequest(req("GET", "/defs", { headers: { authorization: "Bearer secret" } }));
  assert.equal(right.status, 200);
  assert.deepEqual(bodyJson(right).defs, [
    {
      name: "build",
      description: "Builds the target.",
      params: ["target"],
      input_schema: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
        additionalProperties: false,
      },
    },
  ]);
});

test("with no token configured, REST paths are open (loopback default)", async () => {
  const res = await makeHandler().handleRequest(req("GET", "/defs"));
  assert.equal(res.status, 200);
});

// === authorization: capabilities + ownership (OIDC-style principals) ===
//
// A stub authenticator lets these unit tests exercise the capability +
// ownership contract without JWTs (the real JWT verification path is covered
// end-to-end in integration/serve-auth.test.ts).

function principal(subject: string, caps: Capability[], ownsAllRuns = false): Principal {
  return { subject, capabilities: new Set(caps), ownsAllRuns };
}

/** Authenticator that maps a fixed principal to every request. */
function principalAuth(p: Principal): Authenticator {
  return { enabled: true, mode: "oidc", authenticate: () => Promise.resolve({ ok: true, principal: p }) };
}

/** Authenticator that resolves a principal by bearer token, else 401. */
function tokenAuth(map: Record<string, Principal>): Authenticator {
  return {
    enabled: true,
    mode: "oidc",
    authenticate: (header) => {
      const m = /^Bearer\s+(.+)$/.exec(header ?? "");
      const p = m ? map[m[1]] : undefined;
      return Promise.resolve(
        p ? { ok: true, principal: p } : { ok: false, status: 401, code: "E_UNAUTHORIZED", message: "no" },
      );
    },
  };
}

test("authz: a principal without the invoke capability cannot create a run (403)", async () => {
  const h = makeHandler({ authenticator: principalAuth(principal("alice", ["inspect", "cancel"])) });
  const res = await h.handleRequest(
    req("POST", "/build", { headers: { "content-type": "application/json" }, body: JSON.stringify({ target: "x" }) }),
  );
  assert.equal(res.status, 403);
  assert.equal(bodyJson(res).error.code, "E_FORBIDDEN");
});

test("authz: a principal without the inspect capability cannot list or read runs (403)", async () => {
  const h = makeHandler({ authenticator: principalAuth(principal("alice", ["invoke"])) });
  assert.equal((await h.handleRequest(req("GET", "/runs"))).status, 403);
  assert.equal((await h.handleRequest(req("GET", "/defs"))).status, 403);
  assert.equal((await h.handleRequest(req("GET", "/runs/whatever"))).status, 403);
});

test("authz: a principal without the cancel capability cannot cancel a run it owns (403)", async () => {
  const p = principal("alice", ["invoke", "inspect"]);
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: principalAuth(p),
    callTool: () => new Promise<DefCallResult>(() => {}),
  });
  const start = bodyJson(await h.handleRequest(req("POST", "/ping")));
  assert.equal(start.status, "running");
  const cancel = await h.handleRequest(req("POST", `/runs/${start.run_id}/cancel`));
  assert.equal(cancel.status, 403);
  assert.equal(bodyJson(cancel).error.code, "E_FORBIDDEN");
});

test("authz: a principal cannot inspect or cancel another principal's runs (404, not leaked)", async () => {
  const alice = principal("alice", ["invoke", "inspect", "cancel"]);
  const bob = principal("bob", ["invoke", "inspect", "cancel"]);
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: tokenAuth({ "alice-tok": alice, "bob-tok": bob }),
    callTool: async () => ({ text: "ok", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const aliceHdr = { authorization: "Bearer alice-tok" };
  const bobHdr = { authorization: "Bearer bob-tok" };
  const run = bodyJson(await h.handleRequest(req("POST", "/ping?wait=true", { headers: aliceHdr })));
  assert.equal(run.principal, "alice", "the run records its creating principal");

  // Bob cannot see or cancel Alice's run — indistinguishable from nonexistent.
  assert.equal((await h.handleRequest(req("GET", `/runs/${run.run_id}`, { headers: bobHdr }))).status, 404);
  assert.equal((await h.handleRequest(req("GET", `/runs/${run.run_id}/events`, { headers: bobHdr }))).status, 404);
  assert.equal((await h.handleRequest(req("GET", `/runs/${run.run_id}/artifacts`, { headers: bobHdr }))).status, 404);
  assert.equal((await h.handleRequest(req("POST", `/runs/${run.run_id}/cancel`, { headers: bobHdr }))).status, 404);
  // Bob's listing excludes it entirely.
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs", { headers: bobHdr }))).total, 0);

  // Alice sees her own run.
  const aliceGet = await h.handleRequest(req("GET", `/runs/${run.run_id}`, { headers: aliceHdr }));
  assert.equal(aliceGet.status, 200);
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs", { headers: aliceHdr }))).total, 1);
});

// A terminal run record seeded into the registry, owned by `owner`.
function seededRun(runId: string, owner: string): RunRecord {
  return {
    run_id: runId,
    def: "build",
    status: "succeeded",
    started_at: "2026-07-23T00:00:00.000Z",
    ended_at: "2026-07-23T00:00:01.000Z",
    exit_status: 0,
    signal: null,
    result_text: "built",
    result_json: null,
    run_dir: `/runs/${runId}`,
    cancelled: false,
    order: 0,
    principal: owner,
  };
}

test("isolation: an OIDC sub and a client_id with the same raw value are distinct principals — no shared runs or idempotency", async () => {
  // Build both principals through the real subject derivation, so this test
  // fails if principalSubject stops namespacing by claim type.
  const subAlice = principal(principalSubject({ sub: "alice" })!, ["invoke", "inspect", "cancel"]);
  const cidAlice = principal(principalSubject({ client_id: "alice" } as Record<string, unknown>)!, [
    "invoke",
    "inspect",
    "cancel",
  ]);
  assert.notEqual(subAlice.subject, cidAlice.subject, "sub:alice and client_id:alice are distinct subjects");

  let spawns = 0;
  const h = makeHandler({
    tools: [BUILD_TOOL],
    authenticator: tokenAuth({ "sub-tok": subAlice, "cid-tok": cidAlice }),
    callTool: async () => {
      spawns += 1;
      return { text: "built", isError: false, exitStatus: 0, runDir: "/runs/x" };
    },
  });
  const subHdr = { authorization: "Bearer sub-tok" };
  const cidHdr = { authorization: "Bearer cid-tok" };

  // sub:alice creates a run under idempotency key "k".
  const subRun = bodyJson(await h.handleRequest(idemReq("app", "k", subHdr)));
  assert.equal(subRun.status, "succeeded");
  // client_id:alice replaying the SAME key + same args + same workflow must NOT
  // reuse sub:alice's run — the idempotency namespace does not cross principals.
  const cidRun = bodyJson(await h.handleRequest(idemReq("app", "k", cidHdr)));
  assert.notEqual(cidRun.run_id, subRun.run_id, "idempotency reuse does not cross between principals");
  assert.equal(spawns, 2, "each principal spawned its own run");

  // lookupRun: client_id:alice cannot see or cancel sub:alice's run (404, not leaked).
  assert.equal((await h.handleRequest(req("GET", `/runs/${subRun.run_id}`, { headers: cidHdr }))).status, 404);
  assert.equal((await h.handleRequest(req("POST", `/runs/${subRun.run_id}/cancel`, { headers: cidHdr }))).status, 404);
  assert.equal((await h.handleRequest(req("GET", `/runs/${cidRun.run_id}`, { headers: subHdr }))).status, 404);
  // Each principal's listing shows only its own run.
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs", { headers: subHdr }))).total, 1);
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs", { headers: cidHdr }))).total, 1);
});

test("isolation: an OIDC token whose sub is 'operator' or 'anonymous' cannot reach the static/open sentinel principal's runs", async () => {
  const subOperator = principal(principalSubject({ sub: "operator" })!, ["invoke", "inspect", "cancel"]);
  const subAnon = principal(principalSubject({ sub: "anonymous" })!, ["invoke", "inspect", "cancel"]);
  // The namespaced subjects can never equal the bare sentinels.
  assert.equal(subOperator.subject, "sub:operator");
  assert.equal(subAnon.subject, "sub:anonymous");

  const h = makeHandler({
    // Runs owned by the static ("operator") and open ("anonymous") sentinels.
    initialRuns: [seededRun("static-run", "operator"), seededRun("open-run", "anonymous")],
    authenticator: tokenAuth({ "op-tok": subOperator, "anon-tok": subAnon }),
  });
  // Neither sentinel-named OIDC principal can reach either sentinel's run.
  for (const [tok, id] of [
    ["op-tok", "static-run"],
    ["op-tok", "open-run"],
    ["anon-tok", "static-run"],
    ["anon-tok", "open-run"],
  ] as const) {
    const hdr = { authorization: `Bearer ${tok}` };
    assert.equal(
      (await h.handleRequest(req("GET", `/runs/${id}`, { headers: hdr }))).status,
      404,
      `${tok} must not match the ${id} sentinel record`,
    );
  }
  // And the sentinel runs never appear in either principal's listing.
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs", { headers: { authorization: "Bearer op-tok" } }))).total, 0);
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs", { headers: { authorization: "Bearer anon-tok" } }))).total, 0);
});

test("docs exposure can be disabled (404) while /healthz stays open", async () => {
  const h = makeHandler({ exposeDocs: false, token: "secret" });
  assert.equal((await h.handleRequest(req("GET", "/docs"))).status, 404);
  assert.equal((await h.handleRequest(req("GET", "/openapi.json"))).status, 404);
  assert.equal((await h.handleRequest(req("GET", "/healthz"))).status, 200);
});

test("audit: invoke and cancel log the principal + correlation, never the bearer token", async () => {
  const logs: string[] = [];
  const alice = principal("alice", ["invoke", "inspect", "cancel"]);
  const TOKEN = "super-secret-jwt-value";
  let runPromise!: Promise<DefCallResult>;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: tokenAuth({ [TOKEN]: alice }),
    log: (l) => logs.push(l),
    callTool: (_spec, _args, _runId, ctx) => {
      runPromise = new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => resolve({ text: "t", isError: true, exitStatus: 1, signal: "SIGINT" }));
      });
      return runPromise;
    },
  });
  const hdr = { authorization: `Bearer ${TOKEN}`, "x-correlation-id": "cid-1" };
  const start = bodyJson(await h.handleRequest(req("POST", "/ping", { headers: hdr })));
  assert.equal(start.principal, "alice", "the public run object carries the audit principal");
  assert.equal(start.correlation_id, "cid-1");

  await h.handleRequest(req("POST", `/runs/${start.run_id}/cancel`, { headers: { authorization: `Bearer ${TOKEN}` } }));
  await runPromise.catch(() => {});

  // Invoke audit rides the operator start banner emitted by the executor
  // (`callDef`), which is stubbed here — so at the handler level the invoke
  // audit surfaces on the public run object (principal + correlation, asserted
  // above). The banner audit itself is covered by the server-log call test and
  // the serve-auth integration test. The handler still emits the cancel line.
  const joined = logs.join("\n");
  assert.match(joined, /cancelled — principal=alice/, "cancel is audited with who");
  assert.ok(!joined.includes(TOKEN), "the audit log never contains the bearer token");
});

test("malformed percent-encoding in a route segment is a 404 (not a 500) and logs nothing", async () => {
  const logs: string[] = [];
  const h = makeHandler({ log: (l) => logs.push(l) });
  // A run/def lookup over a malformed segment: a bad decode must be a plain 404
  // with the normal JSON error shape, never a thrown URIError → 500 + operator log.
  const cases: Array<[string, string]> = [
    ["GET", "/runs/%zz"],
    ["GET", "/runs/%E0%A4%A/events"],
    ["GET", "/runs/%/artifacts/x"],
    ["POST", "/runs/%zz/cancel"],
    ["POST", "/%"],
  ];
  for (const [method, path] of cases) {
    const res = await h.handleRequest(req(method, path));
    assert.equal(res.status, 404, `${method} ${path} → 404`);
    assert.equal(bodyJson(res).error.code, "E_NOT_FOUND", `${method} ${path} has the normal error shape`);
  }
  assert.deepEqual(logs, [], "a malformed segment produces no operator error line");
});

test("a correlation id with spaces or '=' is replaced and never surfaces verbatim in the audit line", async () => {
  const logs: string[] = [];
  const alice = principal("alice", ["invoke", "inspect", "cancel"]);
  const forged = "x principal=operator";
  let runPromise!: Promise<DefCallResult>;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: tokenAuth({ tok: alice }),
    log: (l) => logs.push(l),
    callTool: (_spec, _args, _runId, ctx) => {
      runPromise = new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => resolve({ text: "t", isError: true, exitStatus: 1 }));
      });
      return runPromise;
    },
  });
  const hdr = { authorization: "Bearer tok", "x-correlation-id": forged };
  const start = bodyJson(await h.handleRequest(req("POST", "/ping", { headers: hdr })));
  // The forged value is rejected and a generated id used instead.
  assert.notEqual(start.correlation_id, forged);
  assert.doesNotMatch(String(start.correlation_id), /principal=operator/);

  await h.handleRequest(req("POST", `/runs/${start.run_id}/cancel`, { headers: { authorization: "Bearer tok" } }));
  await runPromise.catch(() => {});
  const joined = logs.join("\n");
  assert.ok(!joined.includes(forged), "the forged correlation value is absent from the audit line");
  assert.match(joined, /cancelled — principal=alice/, "the real principal is still audited");
});

test("authz: an MCP SSE tools/call is owned and audited by the authenticated principal (not anonymous)", async () => {
  const alice = principal("alice", ["invoke", "inspect", "cancel"]);
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: tokenAuth({ tok: alice }),
    callTool: async () => ({ text: "pong", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const res = await h.handleRequest(
    req("POST", "/mcp", {
      headers: { "content-type": "application/json", accept: "text/event-stream", authorization: "Bearer tok" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "ping", arguments: {} } }),
    }),
  );
  assert.ok(res.stream, "SSE tools/call drives a stream");
  await res.stream!(fakeTarget());
  // The run the deferred SSE stream created carries alice's identity — proof the
  // request context is re-established inside the stream body.
  const listed = bodyJson(await h.handleRequest(req("GET", "/runs", { headers: { authorization: "Bearer tok" } })));
  assert.equal(listed.total, 1);
  assert.equal(listed.runs[0].principal, "alice");
});

test("authz: MCP tools/call without invoke is a JSON-RPC authorization error and spawns nothing", async () => {
  let started = 0;
  const h = makeHandler({
    authenticator: principalAuth(principal("alice", ["inspect"])),
    callTool: async () => {
      started += 1;
      return { text: "x", isError: false, exitStatus: 0 };
    },
  });
  const res = await h.handleRequest(
    req("POST", "/mcp", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(bodyJson(res).error.code, -32003);
  assert.equal(started, 0, "an unauthorized MCP call never reaches the executor");
  // tools/list only needs inspect, which alice has.
  const list = await h.handleRequest(
    req("POST", "/mcp", { headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) }),
  );
  assert.ok(bodyJson(list).result, "tools/list is allowed with the inspect capability");
});

// === POST run: validation ===

test("POST /{name} starts a run", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL] });
  const res = await h.handleRequest(req("POST", "/ping?wait=true"));
  assert.equal(res.status, 200);
  assert.equal(bodyJson(res).status, "succeeded");
});

test("POST /v1/{name} and POST /defs/{name}/runs are 404", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL] });
  const prefixed = await h.handleRequest(req("POST", "/v1/ping?wait=true"));
  assert.equal(prefixed.status, 404);
  const nested = await h.handleRequest(req("POST", "/defs/ping/runs?wait=true"));
  assert.equal(nested.status, 404);
});

test("POST /{name} for an unknown def is 404", async () => {
  const res = await makeHandler().handleRequest(
    req("POST", "/nope", { headers: { "content-type": "application/json" }, body: "{}" }),
  );
  assert.equal(res.status, 404);
  assert.equal(bodyJson(res).error.code, "E_NOT_FOUND");
});

test("POST run with a missing required param is 400", async () => {
  const res = await makeHandler().handleRequest(
    req("POST", "/build", { headers: { "content-type": "application/json" }, body: "{}" }),
  );
  assert.equal(res.status, 400);
  assert.equal(bodyJson(res).error.code, "E_BAD_ARGS");
  assert.match(bodyJson(res).error.message, /target/);
});

test("POST run with a non-string param is 400", async () => {
  const res = await makeHandler().handleRequest(
    req("POST", "/build", { headers: { "content-type": "application/json" }, body: JSON.stringify({ target: 5 }) }),
  );
  assert.equal(res.status, 400);
  assert.match(bodyJson(res).error.message, /target/);
});

test("POST run with an unexpected param key is 400", async () => {
  const res = await makeHandler().handleRequest(
    req("POST", "/build", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "x", bogus: "y" }),
    }),
  );
  assert.equal(res.status, 400);
  assert.match(bodyJson(res).error.message, /bogus/);
});

test("POST run with a non-JSON content type is 415", async () => {
  const res = await makeHandler().handleRequest(
    req("POST", "/build", { headers: { "content-type": "text/plain" }, body: "target=x" }),
  );
  assert.equal(res.status, 415);
  assert.equal(bodyJson(res).error.code, "E_UNSUPPORTED_MEDIA_TYPE");
});

test("POST run past the body cap is 413", async () => {
  const res = await makeHandler().handleRequest(
    req("POST", "/build", { headers: { "content-type": "application/json" }, bodyTooLarge: true }),
  );
  assert.equal(res.status, 413);
  assert.equal(bodyJson(res).error.code, "E_BODY_TOO_LARGE");
});

test("concurrency cap returns 429 beyond the limit", async () => {
  // callTool never resolves, so the first run stays in-flight and the second is
  // rejected by the cap of 1.
  const h = makeHandler({ maxConcurrent: 1, callTool: () => new Promise<DefCallResult>(() => {}) });
  const first = await h.handleRequest(req("POST", "/ping"));
  // ping has no params; empty body is fine.
  const hp = makeHandler({ maxConcurrent: 1, tools: [NOARG_TOOL], callTool: () => new Promise<DefCallResult>(() => {}) });
  const a = await hp.handleRequest(req("POST", "/ping"));
  assert.equal(a.status, 202);
  const b = await hp.handleRequest(req("POST", "/ping"));
  assert.equal(b.status, 429);
  assert.equal(bodyJson(b).error.code, "E_TOO_MANY_RUNS");
  void first;
});

// === async vs wait ===

test("async POST returns 202 with a Location header and a running run object", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], callTool: () => new Promise<DefCallResult>(() => {}) });
  const res = await h.handleRequest(req("POST", "/ping"));
  assert.equal(res.status, 202);
  const body = bodyJson(res);
  assert.equal(body.status, "running");
  assert.equal(res.headers.location, `/runs/${body.run_id}`);
});

test("?wait=true returns 200 with the terminal run object and result_text", async () => {
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async () => ({ text: "hello world", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const res = await h.handleRequest(req("POST", "/ping?wait=true"));
  assert.equal(res.status, 200);
  const body = bodyJson(res);
  assert.equal(body.status, "succeeded");
  assert.equal(body.result_text, "hello world");
  assert.equal(body.run_dir, "/runs/x");
});

test("a workflow failure is not an HTTP error: 200 with status failed and exit_status", async () => {
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async () => ({ text: "workflow ping failed (exit 1)\n\nrun dir: /runs/x", isError: true, exitStatus: 1, runDir: "/runs/x" }),
  });
  const res = await h.handleRequest(req("POST", "/ping?wait=true"));
  assert.equal(res.status, 200);
  const body = bodyJson(res);
  assert.equal(body.status, "failed");
  assert.equal(body.exit_status, 1);
  assert.match(body.result_text, /run dir:/);
});

// === idempotency ===

/** A create request carrying an Idempotency-Key header and JSON args. */
function idemReq(target: string, key: string, headers?: Record<string, string>): ServeRequest {
  return req("POST", "/build?wait=true", {
    headers: { "content-type": "application/json", "idempotency-key": key, ...headers },
    body: JSON.stringify({ target }),
  });
}

test("idempotency: repeating a create with the same key and args returns the original run and never re-spawns", async () => {
  let spawns = 0;
  const h = makeHandler({
    callTool: async () => {
      spawns += 1;
      return { text: "built", isError: false, exitStatus: 0, runDir: "/runs/x" };
    },
  });
  const first = bodyJson(await h.handleRequest(idemReq("app", "key-1")));
  assert.equal(first.status, "succeeded");
  const again = await h.handleRequest(idemReq("app", "key-1"));
  assert.equal(again.status, 200);
  assert.equal(bodyJson(again).run_id, first.run_id, "same run id returned");
  assert.equal(spawns, 1, "the workflow ran exactly once");
});

test("idempotency: the same key with different arguments is 409 and never spawns", async () => {
  let spawns = 0;
  const h = makeHandler({
    callTool: async () => {
      spawns += 1;
      return { text: "built", isError: false, exitStatus: 0, runDir: "/runs/x" };
    },
  });
  await h.handleRequest(idemReq("app", "key-1"));
  const conflict = await h.handleRequest(idemReq("other", "key-1"));
  assert.equal(conflict.status, 409);
  assert.equal(bodyJson(conflict).error.code, "E_IDEMPOTENCY_CONFLICT");
  assert.equal(spawns, 1, "the conflicting request did not start a run");
});

test("idempotency: distinct keys, workflows, and principals are independent", async () => {
  const h = makeHandler({
    token: "secret",
    tools: [BUILD_TOOL, { ...BUILD_TOOL, name: "other_wf", def: "other_wf" }],
    callTool: async () => ({ text: "built", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const auth = { authorization: "Bearer secret" };
  const r1 = bodyJson(await h.handleRequest(idemReq("app", "k", auth)));
  // Different key → new run.
  const r2 = bodyJson(await h.handleRequest(idemReq("app", "k2", auth)));
  assert.notEqual(r2.run_id, r1.run_id);
  // Same key but different workflow → new run (scope includes the workflow).
  const otherWf = req("POST", "/other_wf?wait=true", {
    headers: { "content-type": "application/json", "idempotency-key": "k", ...auth },
    body: JSON.stringify({ target: "app" }),
  });
  const r3 = bodyJson(await h.handleRequest(otherWf));
  assert.notEqual(r3.run_id, r1.run_id, "same key on a different workflow is a separate run");
});

test("idempotency: an evicted original spawns fresh instead of returning a dangling id", async () => {
  const h = makeHandler({
    retainRuns: 1,
    callTool: async () => ({ text: "built", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const first = bodyJson(await h.handleRequest(idemReq("app", "key-1")));
  // A second run under a different key evicts the first (retainRuns=1).
  await h.handleRequest(idemReq("app", "key-2"));
  assert.equal(h.runs.has(first.run_id), false, "original was evicted");
  // Replaying key-1 now must create a new run, not return the evicted id.
  const replay = bodyJson(await h.handleRequest(idemReq("app", "key-1")));
  assert.notEqual(replay.run_id, first.run_id);
  assert.equal(replay.status, "succeeded");
});

// === restart reconstruction (seeded registry) ===

test("initialRuns seed the registry so a restarted server serves prior terminal runs and their idempotency keys", async () => {
  const seeded: RunRecord = {
    run_id: "prior-1",
    def: "build",
    status: "succeeded",
    started_at: "2026-07-23T00:00:00.000Z",
    ended_at: "2026-07-23T00:00:01.000Z",
    exit_status: 0,
    signal: null,
    result_text: "built earlier",
    result_json: null,
    run_dir: "/runs/prior-1",
    cancelled: false,
    order: 0,
    idempotency_key: "anonymous\nbuild\nkey-1",
    args_hash: hashArgs({ target: "app" }),
  };
  const h = makeHandler({
    initialRuns: [seeded],
    callTool: async () => ({ text: "fresh", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  // GET works for the pre-restart run.
  const got = bodyJson(await h.handleRequest(req("GET", "/runs/prior-1")));
  assert.equal(got.status, "succeeded");
  assert.equal(got.result_text, "built earlier");
  // Its idempotency key is honored across the restart: a matching replay
  // returns the reconstructed run rather than spawning a new one.
  const replay = await h.handleRequest(idemReq("app", "key-1"));
  assert.equal(replay.status, 200);
  assert.equal(bodyJson(replay).run_id, "prior-1");
});

test("persistRun fires with the terminal record at finalize", async () => {
  const persisted: RunRecord[] = [];
  const h = makeHandler({
    tools: [NOARG_TOOL],
    persistRun: (r) => persisted.push({ ...r }),
    callTool: async () => ({ text: "ok", isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  await h.handleRequest(req("POST", "/ping?wait=true"));
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].status, "succeeded");
  assert.equal(persisted[0].run_dir, "/runs/x");
});

// === inspection ===

test("GET /runs/{id} for an unknown id is 404, and lists newest first", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }) });
  const notFound = await h.handleRequest(req("GET", "/runs/does-not-exist"));
  assert.equal(notFound.status, 404);

  await h.handleRequest(req("POST", "/ping?wait=true"));
  await h.handleRequest(req("POST", "/ping?wait=true"));
  const list = bodyJson(await h.handleRequest(req("GET", "/runs")));
  assert.equal(list.runs.length, 2);
  // newest first: run-1 then run-0
  assert.equal(list.runs[0].run_id, "run-1");
  assert.equal(list.runs[1].run_id, "run-0");
});

// === retention (bounded in-memory registry) ===

test("count retention evicts only the oldest terminal records, keeping the newest", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], retainRuns: 2, callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }) });
  for (let i = 0; i < 5; i += 1) {
    await h.handleRequest(req("POST", "/ping?wait=true"));
  }
  // 5 completed, retain 2 → only run-3 and run-4 (newest) survive.
  const ids = [...h.runs.keys()].sort();
  assert.deepEqual(ids, ["run-3", "run-4"]);
  const notFound = await h.handleRequest(req("GET", "/runs/run-0"));
  assert.equal(notFound.status, 404, "evicted run is gone from the registry");
});

test("retention never evicts an active run even when the terminal budget is exceeded", async () => {
  let releaseActive!: (r: DefCallResult) => void;
  let calls = 0;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    retainRuns: 1,
    callTool: () => {
      calls += 1;
      // The first call stays in-flight; later calls resolve immediately.
      if (calls === 1) return new Promise<DefCallResult>((r) => (releaseActive = r));
      return Promise.resolve({ text: "ok", isError: false, exitStatus: 0 });
    },
  });
  const active = bodyJson(await h.handleRequest(req("POST", "/ping")));
  assert.equal(active.status, "running");
  // Complete three more runs; with retainRuns=1 they churn, but the active run
  // must never be evicted.
  for (let i = 0; i < 3; i += 1) {
    await h.handleRequest(req("POST", "/ping?wait=true"));
  }
  assert.ok(h.runs.has(active.run_id), "the running run survives eviction");
  releaseActive({ text: "ok", isError: false, exitStatus: 0 });
  await flush();
});

test("age retention evicts a completed run once it is older than the window", async () => {
  let clock = "2026-07-24T00:00:00.000Z";
  const h = makeHandler({
    tools: [NOARG_TOOL],
    retainAgeSec: 60,
    now: () => clock,
    callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }),
  });
  // First run ends at T0.
  const first = bodyJson(await h.handleRequest(req("POST", "/ping?wait=true")));
  assert.ok(h.runs.has(first.run_id));
  // Advance the clock 2 minutes; a new completion triggers age eviction of the
  // now-stale first run (ended > 60s ago).
  clock = "2026-07-24T00:02:00.000Z";
  await h.handleRequest(req("POST", "/ping?wait=true"));
  assert.ok(!h.runs.has(first.run_id), "the stale completed run was evicted");
});

// === /runs pagination (bounded listing) ===

test("GET /runs paginates: bounded default, stable newest-first order, total count", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }) });
  for (let i = 0; i < 5; i += 1) {
    await h.handleRequest(req("POST", "/ping?wait=true"));
  }
  const page = bodyJson(await h.handleRequest(req("GET", "/runs?limit=2")));
  assert.equal(page.total, 5, "total reflects the full registry");
  assert.equal(page.limit, 2);
  assert.equal(page.offset, 0);
  assert.deepEqual(page.runs.map((r: any) => r.run_id), ["run-4", "run-3"], "newest first");

  const next = bodyJson(await h.handleRequest(req("GET", "/runs?limit=2&offset=2")));
  assert.deepEqual(next.runs.map((r: any) => r.run_id), ["run-2", "run-1"], "stable next page");
});

test("GET /runs clamps limit to the maximum and cannot return an unbounded response", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }) });
  await h.handleRequest(req("POST", "/ping?wait=true"));
  const page = bodyJson(await h.handleRequest(req("GET", "/runs?limit=999999")));
  assert.equal(page.limit, 1000, "limit clamped to MAX_RUNS_PAGE");

  // A malformed limit falls back to the bounded default rather than being unbounded.
  const bad = bodyJson(await h.handleRequest(req("GET", "/runs?limit=abc")));
  assert.equal(bad.limit, 100);
});

// === cancellation ===

test("cancel: 202 then terminal cancelled, invoking child + container teardown", async () => {
  let childKilled = false;
  let containerStopped = false;
  let runPromise!: Promise<DefCallResult>;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: (_spec, _args, _runId, ctx) => {
      runPromise = new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => {
          childKilled = true;
          containerStopped = true;
          resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" });
        });
      });
      return runPromise;
    },
  });
  const start = await h.handleRequest(req("POST", "/ping"));
  assert.equal(start.status, 202);
  const runId = bodyJson(start).run_id;

  const cancel = await h.handleRequest(req("POST", `/runs/${runId}/cancel`));
  assert.equal(cancel.status, 202);
  assert.equal(childKilled, true, "child terminator ran");
  assert.equal(containerStopped, true, "container teardown ran");

  await runPromise.catch(() => {});
  await flush();
  const record = bodyJson(await h.handleRequest(req("GET", `/runs/${runId}`)));
  assert.equal(record.status, "cancelled");
});

test("cancel on an unknown run is 404; cancel on a terminal run is 409", async () => {
  const h = makeHandler({ tools: [NOARG_TOOL], callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }) });
  const missing = await h.handleRequest(req("POST", "/runs/nope/cancel"));
  assert.equal(missing.status, 404);

  const start = bodyJson(await h.handleRequest(req("POST", "/ping?wait=true")));
  const again = await h.handleRequest(req("POST", `/runs/${start.run_id}/cancel`));
  assert.equal(again.status, 409);
  assert.equal(bodyJson(again).error.code, "E_RUN_TERMINAL");
});

// === events + artifacts ===

/** Run `ping` to completion with its `run_dir` pointed at a real temp dir. */
async function runWithDir(runDir: string): Promise<{ h: ServeHandler; runId: string }> {
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }),
  });
  const started = bodyJson(await h.handleRequest(req("POST", "/ping?wait=true")));
  return { h, runId: started.run_id };
}

function fakeTarget(): StreamTarget & { chunks: string[] } {
  const chunks: string[] = [];
  return {
    chunks,
    write: (c: string) => {
      chunks.push(c);
      return true;
    },
    drain: () => Promise.resolve(),
    aborted: false,
    onAbort: () => {},
  };
}

test("a terminal run with no directory triggers one tree scan across many requests", async () => {
  // The run finalizes with no runDir (e.g. a spawn failure), so its record's
  // run_dir stays null and the resolver scan always misses.
  let scans = 0;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async () => ({ text: "ok", isError: false, exitStatus: 0 }), // no runDir
    resolveRunDir: () => {
      scans += 1;
      return null;
    },
  });
  const started = bodyJson(await h.handleRequest(req("POST", "/ping?wait=true")));
  assert.equal(started.status, "succeeded"); // terminal
  assert.equal(started.run_dir, null);

  // Hammer the dir-resolving endpoints; the terminal miss is negative-cached so
  // only the first request scans the runs tree.
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await h.handleRequest(req("GET", `/runs/${started.run_id}/events`))).status, 200);
    assert.equal((await h.handleRequest(req("GET", `/runs/${started.run_id}/artifacts`))).status, 200);
    assert.equal((await h.handleRequest(req("GET", `/runs/${started.run_id}/artifacts/x.txt`))).status, 404);
  }
  assert.equal(scans, 1, "a terminal run with no dir scans the tree exactly once, then serves from the negative cache");
});

test("events + artifacts on an unknown run id are 404", async () => {
  const h = makeHandler();
  for (const path of ["/runs/nope/events", "/runs/nope/artifacts", "/runs/nope/artifacts/x.txt"]) {
    const res = await h.handleRequest(req("GET", path));
    assert.equal(res.status, 404, `${path} → 404`);
    assert.equal(bodyJson(res).error.code, "E_NOT_FOUND");
  }
});

test("events + artifacts require the bearer token when one is configured", async () => {
  const h = makeHandler({ token: "secret" });
  for (const path of ["/runs/x/events", "/runs/x/artifacts", "/runs/x/artifacts/f"]) {
    assert.equal((await h.handleRequest(req("GET", path))).status, 401, `${path} → 401`);
  }
});

test("NDJSON events on a terminal run stream the run_summary.jsonl file itself", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-h-ndjson-"));
  try {
    const journal = '{"type":"RUN_START","run_id":"r"}\n{"type":"RUN_END","run_id":"r"}\n';
    writeFileSync(join(runDir, "run_summary.jsonl"), journal);
    const { h, runId } = await runWithDir(runDir);
    const res = await h.handleRequest(req("GET", `/runs/${runId}/events`));
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "application/x-ndjson");
    assert.ok(res.bodyFile && "path" in res.bodyFile, "NDJSON is streamed from a file path, never buffered whole");
    assert.equal(res.bodyFile.path, join(runDir, "run_summary.jsonl"), "the streamed file is the journal");
    assert.equal(res.bodyFile.size, Buffer.byteLength(journal), "exactly the journal's bytes are streamed");
    assert.equal(res.headers["content-length"], String(Buffer.byteLength(journal)));
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("SSE events on a terminal run replay the journal then close with event: end", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-h-sse-"));
  try {
    const lines = ['{"type":"RUN_START","run_id":"r"}', '{"type":"RUN_END","run_id":"r"}'];
    writeFileSync(join(runDir, "run_summary.jsonl"), lines.map((l) => `${l}\n`).join(""));
    const { h, runId } = await runWithDir(runDir);
    const res = await h.handleRequest(req("GET", `/runs/${runId}/events`, { headers: { accept: "text/event-stream" } }));
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "text/event-stream");
    assert.ok(res.stream, "SSE is served as a stream");
    const target = fakeTarget();
    await res.stream!(target);
    const dataPayloads = target.chunks.filter((c) => c.startsWith("data: ")).map((c) => c.slice(6).replace(/\n\n$/, ""));
    assert.deepEqual(dataPayloads, lines);
    assert.equal(target.chunks[target.chunks.length - 1], "event: end\ndata: {}\n\n");
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("artifacts round-trip through the handler: list then byte-identical download", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-h-art-"));
  try {
    mkdirSync(join(runDir, "artifacts"), { recursive: true });
    const payload = Buffer.from("artifact bytes\n binary", "utf8");
    writeFileSync(join(runDir, "artifacts", "out.bin"), payload);
    writeFileSync(join(runDir, "run_summary.jsonl"), "");
    const { h, runId } = await runWithDir(runDir);

    const list = await h.handleRequest(req("GET", `/runs/${runId}/artifacts`));
    assert.equal(list.status, 200);
    assert.deepEqual(
      bodyJson(list).artifacts.map((a: any) => a.path),
      ["out.bin"],
    );

    const dl = await h.handleRequest(req("GET", `/runs/${runId}/artifacts/out.bin`));
    assert.equal(dl.status, 200);
    assert.equal(dl.headers["content-type"], "application/octet-stream");
    assert.match(dl.headers["content-disposition"], /filename="out\.bin"/);
    assert.equal(dl.headers["content-length"], String(payload.length));
    assert.ok(dl.bodyFile && "fd" in dl.bodyFile, "the artifact streams from an already-open descriptor, never buffered whole");
    assert.equal(dl.bodyFile.size, payload.length);
    assert.deepEqual(readFileSync(dl.bodyFile.fd), payload, "the open descriptor reads the published artifact");
    closeSync(dl.bodyFile.fd);

    // Traversal to a run-dir file (not under artifacts/) is a 404.
    const escape = await h.handleRequest(req("GET", `/runs/${runId}/artifacts/${encodeURIComponent("../run_summary.jsonl")}`));
    assert.equal(escape.status, 404);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

/** A stream target that records writes and can be aborted like a disconnecting client. */
function abortableTarget(): StreamTarget & { chunks: string[]; abort: () => void } {
  let aborted = false;
  const cbs: Array<() => void> = [];
  const chunks: string[] = [];
  return {
    chunks,
    write: (c: string) => {
      chunks.push(c);
      return true;
    },
    drain: () => Promise.resolve(),
    get aborted(): boolean {
      return aborted;
    },
    onAbort: (cb: () => void) => void cbs.push(cb),
    abort(): void {
      aborted = true;
      for (const cb of cbs) cb();
    },
  };
}

/** Poll until `target` holds at least `n` SSE `data:` frames. */
async function waitForDataFrames(target: { chunks: string[] }, n: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (target.chunks.filter((c) => c.startsWith("data: ")).length < n) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${n} SSE data frames`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("a live SSE connection resolves the run dir with at most one scan", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-h-scan-"));
  try {
    const journal = join(runDir, "run_summary.jsonl");
    writeFileSync(journal, '{"type":"RUN_START","run_id":"r"}\n');
    let scans = 0;
    const h = makeHandler({
      tools: [NOARG_TOOL],
      // The run never finishes, so `run_dir` is never set on the record and
      // every poll must go through the resolver.
      callTool: () => new Promise<DefCallResult>(() => {}),
      resolveRunDir: () => {
        scans += 1;
        return runDir;
      },
      ssePollMs: 5,
    });
    const started = bodyJson(await h.handleRequest(req("POST", "/ping")));
    const res = await h.handleRequest(req("GET", `/runs/${started.run_id}/events`, { headers: { accept: "text/event-stream" } }));
    assert.ok(res.stream);
    const target = abortableTarget();
    const done = res.stream!(target);
    await waitForDataFrames(target, 1);
    // Grow the journal and wait for its frame — proof that later polls (each of
    // which resolves the run dir) happened after the first scan.
    appendFileSync(journal, '{"type":"STEP_END","status":0}\n');
    await waitForDataFrames(target, 2);
    target.abort();
    await done;
    assert.equal(scans, 1, "the runs tree was scanned exactly once for the whole live stream");
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("an artifact past maxArtifactBytes is 413 while a smaller one still streams", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-h-cap-"));
  try {
    mkdirSync(join(runDir, "artifacts"), { recursive: true });
    writeFileSync(join(runDir, "artifacts", "big.bin"), Buffer.alloc(10, 1));
    writeFileSync(join(runDir, "artifacts", "small.bin"), Buffer.alloc(4, 2));
    writeFileSync(join(runDir, "run_summary.jsonl"), "");
    const h = makeHandler({
      tools: [NOARG_TOOL],
      maxArtifactBytes: 4,
      callTool: async () => ({ text: "ok", isError: false, exitStatus: 0, runDir }),
    });
    const started = bodyJson(await h.handleRequest(req("POST", "/ping?wait=true")));

    const big = await h.handleRequest(req("GET", `/runs/${started.run_id}/artifacts/big.bin`));
    assert.equal(big.status, 413);
    assert.equal(bodyJson(big).error.code, "E_ARTIFACT_TOO_LARGE");
    assert.match(bodyJson(big).error.message, /JAIPH_SERVE_MAX_ARTIFACT_BYTES/);

    const small = await h.handleRequest(req("GET", `/runs/${started.run_id}/artifacts/small.bin`));
    assert.equal(small.status, 200);
    assert.equal(small.bodyFile!.size, 4);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("artifacts list is empty for a run with no published files", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "jaiph-h-empty-"));
  try {
    writeFileSync(join(runDir, "run_summary.jsonl"), "");
    const { h, runId } = await runWithDir(runDir);
    const list = await h.handleRequest(req("GET", `/runs/${runId}/artifacts`));
    assert.deepEqual(bodyJson(list).artifacts, []);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

// === MCP Streamable HTTP (POST /mcp) ===
//
// The embedded MCP engine reuses the exact stdio protocol machine; these tests
// pin that a POST /mcp `tools/call` funnels into the SAME run registry,
// concurrency cap, and auth boundary as the REST surface — the acceptance
// contract for one process serving both transports against one generation.

const mcpPost = (body: unknown, headers?: Record<string, string>): ServeRequest =>
  req("POST", "/mcp", { headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("POST /mcp initialize returns a JSON-RPC result over application/json", async () => {
  const res = await makeHandler().handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
  );
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /application\/json/);
  const body = bodyJson(res);
  assert.equal(body.id, 1);
  assert.equal(body.result.protocolVersion, "2025-06-18");
  assert.equal(body.result.serverInfo.name, "jaiph");
});

test("POST /mcp tools/list returns the same tools as the REST surface", async () => {
  const res = await makeHandler().handleRequest(mcpPost({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  const body = bodyJson(res);
  assert.deepEqual(
    body.result.tools.map((t: { name: string }) => t.name),
    ["build"],
  );
});

test("POST /mcp tools/call runs the workflow and registers it in the same run registry", async () => {
  const seen: Array<{ def: string; runId: string }> = [];
  const h = makeHandler({
    callTool: async (spec, _args, runId) => {
      seen.push({ def: spec.def, runId });
      return { text: "built ok", isError: false, exitStatus: 0, runDir: "/runs/x" };
    },
  });
  const res = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "build", arguments: { target: "app" } } }),
  );
  const body = bodyJson(res);
  assert.equal(body.id, 3);
  assert.equal(body.result.isError, false);
  assert.equal(body.result.content[0].text, "built ok");
  // The MCP call is now a first-class run: it appears in the REST registry,
  // succeeded, and reused the injected executor exactly once.
  assert.equal(seen.length, 1);
  assert.equal(seen[0].def, "build");
  const listed = bodyJson(await h.handleRequest(req("GET", "/runs")));
  assert.equal(listed.total, 1);
  assert.equal(listed.runs[0].run_id, seen[0].runId);
  assert.equal(listed.runs[0].status, "succeeded");
});

test("POST /mcp tools/call failure comes back as isError, not a protocol error", async () => {
  const h = makeHandler({
    callTool: async () => ({ text: "boom detail", isError: true, exitStatus: 1 }),
  });
  const res = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "build", arguments: { target: "x" } } }),
  );
  const body = bodyJson(res);
  assert.equal(body.result.isError, true);
  assert.equal(body.result.content[0].text, "boom detail");
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs"))).runs[0].status, "failed");
});

test("POST /mcp tools/call obeys the shared concurrency cap (MCP analogue of 429)", async () => {
  // The first call never resolves so it holds the only slot; the second must be
  // refused as an isError result naming the cap, and must NOT start a run.
  let started = 0;
  const h = makeHandler({
    maxConcurrent: 1,
    callTool: () => {
      started += 1;
      return new Promise<DefCallResult>(() => {});
    },
  });
  void h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "build", arguments: { target: "a" } } }),
  );
  await flush();
  const res = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "build", arguments: { target: "b" } } }),
  );
  const body = bodyJson(res);
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /too many concurrent runs/);
  assert.equal(started, 1, "the capped call never reached the executor");
});

test("POST /mcp notifications settle as 202 with no body", async () => {
  const res = await makeHandler().handleRequest(mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" }));
  assert.equal(res.status, 202);
  assert.equal(res.body, "");
});

test("POST /mcp requires the bearer token when one is configured", async () => {
  const h = makeHandler({ token: "secret" });
  const none = await h.handleRequest(mcpPost({ jsonrpc: "2.0", id: 7, method: "tools/list" }));
  assert.equal(none.status, 401);
  assert.equal(bodyJson(none).error.code, "E_UNAUTHORIZED");
  const ok = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 7, method: "tools/list" }, { authorization: "Bearer secret" }),
  );
  assert.equal(ok.status, 200);
  assert.equal(bodyJson(ok).result.tools[0].name, "build");
});

test("GET /mcp is 405 (no server-initiated stream offered)", async () => {
  const res = await makeHandler().handleRequest(req("GET", "/mcp"));
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, "POST");
});

test("POST /mcp tools/call streams progress as SSE when the client accepts it", async () => {
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: async (_spec, _args, _runId, ctx) => {
      ctx.onStep?.("def", "ping");
      ctx.onStep?.("script", "ping_sh");
      return { text: "pong", isError: false, exitStatus: 0 };
    },
  });
  const res = await h.handleRequest(
    mcpPost(
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ping", arguments: {}, _meta: { progressToken: "p" } } },
      { accept: "text/event-stream" },
    ),
  );
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /text\/event-stream/);
  assert.ok(res.stream, "SSE response drives a stream");
  const target = fakeTarget();
  await res.stream!(target);
  const messages = target.chunks
    .filter((c) => c.startsWith("data: "))
    .map((c) => JSON.parse(c.slice("data: ".length)));
  const progress = messages.filter((m) => m.method === "notifications/progress");
  assert.equal(progress.length, 2, "each step boundary emits one progress notification");
  assert.equal(progress[1].params.progress, 2);
  const result = messages.find((m) => m.id === 8);
  assert.equal(result.result.content[0].text, "pong");
});

test("POST /mcp cancel (notifications/cancelled) marks the shared run cancelled, not failed", async () => {
  // MCP cancel must share the REST cancel contract: the run registry records
  // `cancelled`, not a generic `failed` from the killed child's nonzero exit.
  let runPromise!: Promise<DefCallResult>;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: (_spec, _args, _runId, ctx) => {
      runPromise = new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => {
          resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" });
        });
      });
      return runPromise;
    },
  });
  const call = h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ping", arguments: {} } }),
  );
  await flush();
  const listed = bodyJson(await h.handleRequest(req("GET", "/runs?limit=1")));
  assert.equal(listed.runs[0].status, "running");
  const runId = listed.runs[0].run_id;

  const notify = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } }),
  );
  assert.equal(notify.status, 202);
  await runPromise.catch(() => {});
  const settled = await call;
  // Cancelled requests produce no JSON-RPC response.
  assert.equal(settled.status, 202);
  assert.equal(settled.body, "");
  assert.equal(bodyJson(await h.handleRequest(req("GET", `/runs/${runId}`))).status, "cancelled");
});

test("POST /runs/{id}/cancel cancels an MCP-initiated run in the shared registry", async () => {
  let childKilled = false;
  let runPromise!: Promise<DefCallResult>;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: (_spec, _args, _runId, ctx) => {
      runPromise = new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => {
          childKilled = true;
          resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" });
        });
      });
      return runPromise;
    },
  });
  const call = h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "ping", arguments: {} } }),
  );
  await flush();
  const runId = bodyJson(await h.handleRequest(req("GET", "/runs?limit=1"))).runs[0].run_id;

  const cancel = await h.handleRequest(req("POST", `/runs/${runId}/cancel`));
  assert.equal(cancel.status, 202);
  assert.equal(childKilled, true, "REST cancel tears down the MCP call's child");
  await runPromise.catch(() => {});
  await call;
  assert.equal(bodyJson(await h.handleRequest(req("GET", `/runs/${runId}`))).status, "cancelled");
});

test("POST /mcp notifications/cancelled is principal-scoped: B cannot cancel A's call, A can", async () => {
  // Over HTTP a cancel must be scoped to the sending principal: a valid token
  // with no ownership of the target call is a no-op, even though ids are guessable.
  const alice = principal("alice", ["invoke", "inspect", "cancel"]);
  const bob = principal("bob", ["invoke", "inspect", "cancel"]);
  let aliceRunId = "";
  let aliceResolve!: (r: DefCallResult) => void;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: tokenAuth({ "alice-tok": alice, "bob-tok": bob }),
    callTool: (_spec, _args, runId, ctx) => {
      aliceRunId = runId;
      return new Promise<DefCallResult>((resolve) => {
        aliceResolve = resolve;
        ctx.onCancelHandle?.(() => resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" }));
      });
    },
  });
  const aliceHdr = { authorization: "Bearer alice-tok" };
  const bobHdr = { authorization: "Bearer bob-tok" };

  // Alice starts a tools/call with client id 1 (JSON mode, stays in flight).
  const aliceCall = h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ping", arguments: {} } }, aliceHdr),
  );
  await flush();
  assert.equal(bodyJson(await h.handleRequest(req("GET", `/runs/${aliceRunId}`, { headers: aliceHdr }))).status, "running");

  // Bob sends notifications/cancelled for Alice's id — 202, but it does NOT cancel.
  const bobCancel = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }, bobHdr),
  );
  assert.equal(bobCancel.status, 202);
  await flush();
  assert.equal(
    bodyJson(await h.handleRequest(req("GET", `/runs/${aliceRunId}`, { headers: aliceHdr }))).status,
    "running",
    "B's cancel for A's request id is a no-op",
  );

  // Alice's own notifications/cancelled cancels her call.
  const aliceCancel = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }, aliceHdr),
  );
  assert.equal(aliceCancel.status, 202);
  await aliceCall;
  assert.equal(
    bodyJson(await h.handleRequest(req("GET", `/runs/${aliceRunId}`, { headers: aliceHdr }))).status,
    "cancelled",
    "A's own cancel takes effect",
  );
  void aliceResolve;
});

test("POST /mcp notifications/cancelled without the cancel capability cannot cancel the principal's own call", async () => {
  const carol = principal("carol", ["invoke", "inspect"]); // no `cancel`
  let runId = "";
  const h = makeHandler({
    tools: [NOARG_TOOL],
    authenticator: tokenAuth({ tok: carol }),
    callTool: (_spec, _args, rid, ctx) => {
      runId = rid;
      return new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" }));
      });
    },
  });
  const hdr = { authorization: "Bearer tok" };
  const call = h.handleRequest(
    mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ping", arguments: {} } }, hdr),
  );
  await flush();
  const cancel = await h.handleRequest(
    mcpPost({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }, hdr),
  );
  assert.equal(cancel.status, 202, "the notification is still accepted");
  await flush();
  assert.equal(
    bodyJson(await h.handleRequest(req("GET", `/runs/${runId}`, { headers: hdr }))).status,
    "running",
    "without the cancel capability the call is not cancelled",
  );
  void call;
});

test("POST /mcp: two concurrent same-id tools/call are independent and each returns its own result", async () => {
  // The bug: two tools/call sharing a client id clobbered one entry. Each must
  // now be tracked independently and complete with its own result.
  const resolvers: Array<(r: DefCallResult) => void> = [];
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: () => new Promise<DefCallResult>((resolve) => resolvers.push(resolve)),
  });
  const mk = (): ServeRequest =>
    mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ping", arguments: {} } });
  const a = h.handleRequest(mk());
  const b = h.handleRequest(mk());
  await flush();
  // Both are registered as distinct running runs despite the shared id 1.
  assert.equal(bodyJson(await h.handleRequest(req("GET", "/runs"))).total, 2, "same-id calls are tracked independently");
  assert.equal(resolvers.length, 2);
  resolvers[0]({ text: "first", isError: false, exitStatus: 0 });
  resolvers[1]({ text: "second", isError: false, exitStatus: 0 });
  const resA = bodyJson(await a);
  const resB = bodyJson(await b);
  assert.equal(resA.id, 1);
  assert.equal(resB.id, 1);
  assert.deepEqual(
    [resA.result.content[0].text, resB.result.content[0].text].sort(),
    ["first", "second"],
    "each same-id call returns its own result",
  );
});

test("POST /mcp: SSE hangup on one of two same-id calls cancels only that call", async () => {
  const handles: Array<{ runId: string; resolve: (r: DefCallResult) => void }> = [];
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: (_spec, _args, runId, ctx) =>
      new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" }));
        handles.push({ runId, resolve });
      }),
  });
  const mk = (): ServeRequest =>
    mcpPost(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ping", arguments: {} } },
      { accept: "text/event-stream" },
    );
  const resA = await h.handleRequest(mk());
  const resB = await h.handleRequest(mk());
  assert.ok(resA.stream && resB.stream, "both same-id SSE calls drive their own stream");
  const targetA = abortableTarget();
  const targetB = abortableTarget();
  const streamA = resA.stream!(targetA);
  const streamB = resB.stream!(targetB);
  await flush();
  assert.equal(handles.length, 2, "both calls started");

  // Hang up call A only.
  targetA.abort();
  await flush();
  assert.equal(
    bodyJson(await h.handleRequest(req("GET", `/runs/${handles[0].runId}`))).status,
    "cancelled",
    "the hung-up call is cancelled through its captured handle",
  );
  assert.equal(
    bodyJson(await h.handleRequest(req("GET", `/runs/${handles[1].runId}`))).status,
    "running",
    "the other same-id call is untouched",
  );

  // Finish call B cleanly.
  handles[1].resolve({ text: "done b", isError: false, exitStatus: 0 });
  await streamA;
  await streamB;
  assert.equal(bodyJson(await h.handleRequest(req("GET", `/runs/${handles[1].runId}`))).status, "succeeded");
});

test("POST /mcp SSE hangup cancels the run through the shared cancel path", async () => {
  let runPromise!: Promise<DefCallResult>;
  const h = makeHandler({
    tools: [NOARG_TOOL],
    callTool: (_spec, _args, _runId, ctx) => {
      runPromise = new Promise<DefCallResult>((resolve) => {
        ctx.onCancelHandle?.(() => {
          resolve({ text: "terminated by signal SIGINT", isError: true, exitStatus: 1, signal: "SIGINT" });
        });
      });
      return runPromise;
    },
  });
  const res = await h.handleRequest(
    mcpPost(
      { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "ping", arguments: {} } },
      { accept: "text/event-stream" },
    ),
  );
  assert.ok(res.stream);
  const target = abortableTarget();
  const streaming = res.stream!(target);
  await flush();
  const runId = bodyJson(await h.handleRequest(req("GET", "/runs?limit=1"))).runs[0].run_id;
  target.abort();
  await runPromise.catch(() => {});
  await streaming;
  assert.equal(bodyJson(await h.handleRequest(req("GET", `/runs/${runId}`))).status, "cancelled");
});

// === typed defs: request-body type check (400) and record result_json ===

test("POST a typed def: a bad body is a 400 with the argument message", async () => {
  const h = makeHandler({ tools: [POINT_TOOL] });
  const res = await h.handleRequest(req("POST", "/point", { body: JSON.stringify({ p: { x: "nope" } }) }));
  assert.equal(res.status, 400);
  const b = bodyJson(res);
  assert.equal(b.error.code, "E_BAD_ARGS");
  assert.match(b.error.message, /^argument "p": /);
});

test("POST a typed def: a native object body is canonicalised for the run", async () => {
  const seen: Array<Record<string, string>> = [];
  const h = makeHandler({
    tools: [POINT_TOOL],
    callTool: async (_spec, args) => {
      seen.push(args);
      return { text: '{"x":1}', isError: false, exitStatus: 0, runDir: "/runs/x" };
    },
  });
  const res = await h.handleRequest(req("POST", "/point?wait=true", { body: JSON.stringify({ p: { x: 1 } }) }));
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [{ p: '{"x":1}' }]);
});

test("POST a record-returning def: the run response carries result_json as a JSON value", async () => {
  const h = makeHandler({
    tools: [POINT_TOOL],
    callTool: async () => ({ text: '{"x":1}', isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const res = await h.handleRequest(req("POST", "/point?wait=true", { body: JSON.stringify({ p: { x: 1 } }) }));
  assert.equal(res.status, 200);
  const b = bodyJson(res);
  assert.equal(b.result_text, '{"x":1}');
  assert.deepEqual(b.result_json, { x: 1 });
});

test("POST an untyped def: the run response has result_json null", async () => {
  const h = makeHandler({ callTool: async () => ({ text: "built app", isError: false, exitStatus: 0, runDir: "/runs/x" }) });
  const res = await h.handleRequest(req("POST", "/build?wait=true", { body: JSON.stringify({ target: "app" }) }));
  assert.equal(res.status, 200);
  assert.equal(bodyJson(res).result_json, null);
});

test("HTTP MCP: a typed tools/call over POST /mcp returns structuredContent, like stdio", async () => {
  const h = makeHandler({
    tools: [POINT_TOOL],
    callTool: async () => ({ text: '{"x":1}', isError: false, exitStatus: 0, runDir: "/runs/x" }),
  });
  const res = await h.handleRequest(
    req("POST", "/mcp", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "point", arguments: { p: { x: 1 } } } }),
    }),
  );
  assert.equal(res.status, 200);
  const msg = bodyJson(res);
  assert.equal(msg.result.isError, false);
  assert.deepEqual(msg.result.content, [{ type: "text", text: '{"x":1}' }]);
  assert.deepEqual(msg.result.structuredContent, { x: 1 });
});

test("HTTP MCP: a typed tools/call type error over POST /mcp is an isError result, not a JSON-RPC error", async () => {
  const h = makeHandler({ tools: [POINT_TOOL] });
  const res = await h.handleRequest(
    req("POST", "/mcp", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "point", arguments: { p: { x: "no" } } } }),
    }),
  );
  assert.equal(res.status, 200);
  const msg = bodyJson(res);
  assert.equal(msg.error, undefined);
  assert.equal(msg.result.isError, true);
  assert.match(msg.result.content[0].text, /^argument "p": /);
});

// === static token in a configurable header (JAIPH_SERVE_TOKEN_HEADER) ===

function tokenHeaderHandler(tokenHeader: string | undefined, log?: (line: string) => void): ServeHandler {
  return makeHandler({
    authenticator: createAuthenticator({ token: "hdr-s3cret", tokenHeader }),
    log,
  });
}

const MCP_TOOLS_LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

test("token header: accepted on every authenticated route (REST, /mcp, invoke)", async () => {
  const h = tokenHeaderHandler("X-Jaiph-Token");
  const headers = { "x-jaiph-token": "hdr-s3cret" };
  assert.equal((await h.handleRequest(req("GET", "/defs", { headers }))).status, 200);
  assert.equal((await h.handleRequest(req("GET", "/runs", { headers }))).status, 200);
  const mcp = await h.handleRequest(req("POST", "/mcp", { headers, body: MCP_TOOLS_LIST }));
  assert.equal(mcp.status, 200);
  assert.deepEqual(bodyJson(mcp).result.tools.map((t: { name: string }) => t.name), ["build"]);
  const run = await h.handleRequest(req("POST", "/build?wait=true", { headers, body: '{"target":"x"}' }));
  assert.equal(run.status, 200);
});

test("token header: a wrong token in it is 401 on REST and /mcp", async () => {
  const h = tokenHeaderHandler("X-Jaiph-Token");
  const headers = { "x-jaiph-token": "wrong" };
  for (const r of [
    req("GET", "/defs", { headers }),
    req("POST", "/mcp", { headers, body: MCP_TOOLS_LIST }),
  ]) {
    const res = await h.handleRequest(r);
    assert.equal(res.status, 401, `${r.method} ${r.path}`);
    assert.equal(bodyJson(res).error.code, "E_UNAUTHORIZED");
  }
});

test("token header: Authorization: Bearer still works when the header is configured", async () => {
  const h = tokenHeaderHandler("X-Jaiph-Token");
  const res = await h.handleRequest(req("GET", "/defs", { headers: { authorization: "Bearer hdr-s3cret" } }));
  assert.equal(res.status, 200);
});

test("token header: ignored when unset — the token in any other header is 401", async () => {
  const h = tokenHeaderHandler(undefined);
  const res = await h.handleRequest(req("GET", "/defs", { headers: { "x-jaiph-token": "hdr-s3cret" } }));
  assert.equal(res.status, 401);
});

test("token header: its value never reaches the server log or run metadata", async () => {
  const lines: string[] = [];
  const h = tokenHeaderHandler("X-Jaiph-Token", (line) => lines.push(line));
  for (const value of ["hdr-s3cret", "wrong-hdr-value"]) {
    const headers = { "x-jaiph-token": value };
    await h.handleRequest(req("GET", "/defs", { headers }));
    await h.handleRequest(req("POST", "/mcp", { headers, body: MCP_TOOLS_LIST }));
    await h.handleRequest(req("POST", "/build?wait=true", { headers, body: '{"target":"x"}' }));
  }
  await flush();
  const runs = await h.handleRequest(req("GET", "/runs", { headers: { "x-jaiph-token": "hdr-s3cret" } }));
  for (const text of [lines.join("\n"), runs.body]) {
    assert.ok(!text.includes("hdr-s3cret"), "the token never appears");
    assert.ok(!text.includes("wrong-hdr-value"), "a refused value never appears");
    assert.ok(!/x-jaiph-token/i.test(text), "the header is not echoed");
  }
});
