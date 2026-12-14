import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runUsage } from "./usage";
import { ServeHandler, readAgentUsage } from "../serve";
import { parseClaudeUsage } from "../shared/agent-usage";
import type { AgentBackend } from "../../runtime";

// Fake `claude` / `cursor-agent` commands (one dir per script body, put first on
// PATH) and a fake models endpoint. Every case runs through both surfaces —
// `jaiph usage --json` (runUsage) and `GET /usage` (ServeHandler) — and the two
// must print the same object.

// Deadline for the timeout cases (it appears in their error text). Every other
// case gets a generous deadline so a loaded CI machine spawning the fake binary
// cannot turn a fast answer into a spurious timeout.
const TIMEOUT_MS = 400;
const OK_TIMEOUT_MS = 10_000;
const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const GOOD_KEY = "good-key-0123456789";
const SECRET = "sk-secret-value-abcdef123456";

const dirs: string[] = [];
function fakeBin(name: string, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-usage-bin-"));
  dirs.push(dir);
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return dir;
}

let server: Server;
let base = "";
test.before(async () => {
  // `/slow/*` never answers (timeout); otherwise 200 for GOOD_KEY as a bearer or
  // x-api-key, else 401 with a body that echoes the presented credential.
  server = createServer((req, res) => {
    if (req.url?.startsWith("/slow/")) return;
    const presented = String(req.headers["x-api-key"] ?? req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (req.url?.endsWith("/v1/models") && presented === GOOD_KEY) {
      res.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
      return;
    }
    res.writeHead(401, { "content-type": "application/json" }).end(`{"error":"bad key ${presented}"}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
test.after(() => {
  server.closeAllConnections();
  server.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Host env with no agent credentials, `extra` layered on (PATH prefixed with `binDir`). */
function envWith(extra: Record<string, string>, binDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: binDir ? `${binDir}:${process.env.PATH}` : process.env.PATH, HOME: tmpdir() };
  return { ...env, ...extra };
}

async function viaCli(backend: AgentBackend, env: NodeJS.ProcessEnv, timeoutMs = OK_TIMEOUT_MS): Promise<string> {
  const out: string[] = [];
  const sink = { write: (t: string) => out.push(t) };
  assert.equal(await runUsage(["--json", "--backend", backend], env, { timeoutMs, nowMs: NOW }, sink), 0);
  return out.join("");
}

type ServeRequest = Parameters<ServeHandler["handleRequest"]>[0];

const TOKEN = "serve-token";
function handlerFor(env: NodeJS.ProcessEnv, defaultBackend: AgentBackend = "cursor", timeoutMs = OK_TIMEOUT_MS): ServeHandler {
  return new ServeHandler({
    version: "0.0.0-test",
    serverTitle: "t",
    token: TOKEN,
    maxConcurrent: 1,
    now: () => new Date(NOW).toISOString(),
    getTools: () => [],
    callTool: async () => ({ ok: true, text: "", exitStatus: 0 }) as never,
    readUsage: (b) => readAgentUsage(b ?? defaultBackend, env, { timeoutMs, nowMs: NOW }),
  });
}

function usageReq(query: string, auth: string | null = `Bearer ${TOKEN}`): ServeRequest {
  return {
    method: "GET",
    path: "/usage",
    query: new URLSearchParams(query),
    headers: auth ? { authorization: auth } : {},
    body: "",
  };
}

async function viaServe(backend: AgentBackend, env: NodeJS.ProcessEnv, timeoutMs = OK_TIMEOUT_MS): Promise<string> {
  const res = await handlerFor(env, "cursor", timeoutMs).handleRequest(usageReq(`backend=${backend}`));
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/json");
  return `${res.body}\n`;
}

const nulls = { session: null, week: null };

interface Case {
  name: string;
  backend: AgentBackend;
  env: () => NodeJS.ProcessEnv;
  expected: object;
}

const CASES: Case[] = [
  {
    name: "claude stored login: logged in, quota and session reset parsed",
    backend: "claude",
    env: () =>
      envWith(
        {},
        fakeBin(
          "claude",
          'echo "Current session: 23% used · resets 3pm (UTC)"; echo "Current week (all models): 45% used · resets Dec 15, 9am (UTC)"',
        ),
      ),
    expected: { backend: "claude", logged_in: true, quota: { session: 23, week: 45 }, resets_at: "2026-12-12T15:00:00Z", error: null },
  },
  {
    name: "claude stored login: logged out (non-zero exit)",
    backend: "claude",
    env: () => envWith({}, fakeBin("claude", 'echo "Invalid API key · Please run /login" >&2; exit 1')),
    expected: {
      backend: "claude",
      logged_in: false,
      quota: nulls,
      resets_at: null,
      error: 'claude -p "/usage" failed (exit status 1: Invalid API key · Please run /login)',
    },
  },
  {
    name: "claude stored login: timeout",
    backend: "claude",
    env: () => envWith({}, fakeBin("claude", "sleep 30")),
    expected: { backend: "claude", logged_in: false, quota: nulls, resets_at: null, error: 'claude -p "/usage" timed out after 0.4s' },
  },
  {
    name: "claude token: logged in (credential authenticates), quota nulls",
    backend: "claude",
    env: () => envWith({ CLAUDE_CODE_OAUTH_TOKEN: GOOD_KEY, ANTHROPIC_BASE_URL: base }, fakeBin("claude", "exit 99")),
    expected: { backend: "claude", logged_in: true, quota: nulls, resets_at: null, error: null },
  },
  {
    name: "claude API key: logged out (endpoint rejects it)",
    backend: "claude",
    env: () => envWith({ ANTHROPIC_API_KEY: SECRET, ANTHROPIC_BASE_URL: base }),
    expected: {
      backend: "claude",
      logged_in: false,
      quota: nulls,
      resets_at: null,
      error: "checking the claude credential failed (HTTP 401)",
    },
  },
  {
    name: "claude token: timeout",
    backend: "claude",
    env: () => envWith({ CLAUDE_CODE_OAUTH_TOKEN: GOOD_KEY, ANTHROPIC_BASE_URL: `${base}/slow` }),
    expected: {
      backend: "claude",
      logged_in: false,
      quota: nulls,
      resets_at: null,
      error: "checking the claude credential timed out after 0.4s",
    },
  },
  {
    name: "cursor: logged in (cursor-agent models succeeds)",
    backend: "cursor",
    env: () => envWith({}, fakeBin("cursor-agent", '[ "$1" = models ] && echo "auto"')),
    expected: { backend: "cursor", logged_in: true, quota: nulls, resets_at: null, error: null },
  },
  {
    name: "cursor: logged out",
    backend: "cursor",
    env: () => envWith({}, fakeBin("cursor-agent", 'echo "Not logged in" >&2; exit 2')),
    expected: {
      backend: "cursor",
      logged_in: false,
      quota: nulls,
      resets_at: null,
      error: "cursor-agent models failed (exit status 2: Not logged in)",
    },
  },
  {
    name: "cursor: timeout",
    backend: "cursor",
    env: () => envWith({}, fakeBin("cursor-agent", "sleep 30")),
    expected: { backend: "cursor", logged_in: false, quota: nulls, resets_at: null, error: "cursor-agent models timed out after 0.4s" },
  },
  {
    name: "codex: logged in (GET /v1/models with the key)",
    backend: "codex",
    env: () => envWith({ OPENAI_API_KEY: GOOD_KEY, JAIPH_CODEX_API_URL: `${base}/v1/chat/completions` }),
    expected: { backend: "codex", logged_in: true, quota: nulls, resets_at: null, error: null },
  },
  {
    name: "codex: logged out (endpoint rejects the key)",
    backend: "codex",
    env: () => envWith({ OPENAI_API_KEY: SECRET, JAIPH_CODEX_API_URL: `${base}/v1/chat/completions` }),
    expected: { backend: "codex", logged_in: false, quota: nulls, resets_at: null, error: "checking the codex credential failed (HTTP 401)" },
  },
  {
    name: "codex: logged out (no key)",
    backend: "codex",
    env: () => envWith({ JAIPH_CODEX_API_URL: `${base}/v1/chat/completions` }),
    expected: { backend: "codex", logged_in: false, quota: nulls, resets_at: null, error: "no codex API key is set" },
  },
  {
    name: "codex: timeout",
    backend: "codex",
    env: () => envWith({ OPENAI_API_KEY: GOOD_KEY, JAIPH_CODEX_API_URL: `${base}/slow/v1/chat/completions` }),
    expected: { backend: "codex", logged_in: false, quota: nulls, resets_at: null, error: "checking the codex credential timed out after 0.4s" },
  },
];

for (const c of CASES) {
  const timeoutMs = c.name.endsWith(": timeout") ? TIMEOUT_MS : OK_TIMEOUT_MS;
  test(`jaiph usage --json: ${c.name}`, async () => {
    assert.equal(await viaCli(c.backend, c.env(), timeoutMs), `${JSON.stringify(c.expected)}\n`);
  });
  test(`GET /usage: ${c.name}`, async () => {
    assert.equal(await viaServe(c.backend, c.env(), timeoutMs), `${JSON.stringify(c.expected)}\n`);
  });
}

test("no credential value or credential variable name appears, even when the backend prints them", async () => {
  const bin = fakeBin("cursor-agent", 'echo "key $CURSOR_API_KEY rejected; check CURSOR_API_KEY" >&2; exit 1');
  const env = envWith({ CURSOR_API_KEY: SECRET }, bin);
  const expected = `${JSON.stringify({
    backend: "cursor",
    logged_in: false,
    quota: nulls,
    resets_at: null,
    error: "cursor-agent models failed (exit status 1: key [REDACTED] rejected; check [credential])",
  })}\n`;
  for (const out of [await viaCli("cursor", env), await viaServe("cursor", env)]) {
    assert.equal(out, expected);
    assert.ok(!out.includes(SECRET) && !out.includes("CURSOR_API_KEY"));
  }
  // The models endpoint echoes the rejected key in its body; the body is never read.
  const claudeEnv = envWith({ ANTHROPIC_API_KEY: SECRET, ANTHROPIC_BASE_URL: base });
  for (const out of [await viaCli("claude", claudeEnv), await viaServe("claude", claudeEnv)]) {
    assert.ok(!out.includes(SECRET) && !out.includes("ANTHROPIC_API_KEY"), out);
  }
});

test("GET /usage: needs the serve token, rejects an unknown backend, defaults to the served backend", async () => {
  const env = envWith({}, fakeBin("cursor-agent", "exit 0"));
  const h = handlerFor(env, "cursor");
  assert.equal((await h.handleRequest(usageReq("", null))).status, 401);
  assert.equal((await h.handleRequest(usageReq("", "Bearer wrong"))).status, 401);
  const bad = await h.handleRequest(usageReq("backend=gpt"));
  assert.equal(bad.status, 400);
  assert.equal(bad.body, JSON.stringify({ error: { code: "E_BAD_ARGS", message: "backend must be one of claude, cursor, codex" } }));
  const res = await h.handleRequest(usageReq(""));
  assert.equal(res.body, JSON.stringify({ backend: "cursor", logged_in: true, quota: nulls, resets_at: null, error: null }));
});

test("GET /usage is in the OpenAPI document", async () => {
  const res = await handlerFor(envWith({})).handleRequest({ ...usageReq(""), path: "/openapi.json" });
  const doc = JSON.parse(res.body) as { paths: Record<string, { get?: { operationId?: string; security?: unknown } }> };
  assert.equal(doc.paths["/usage"]?.get?.operationId, "getUsage");
  assert.deepEqual(doc.paths["/usage"]?.get?.security, [{ bearer: [] }]);
});

test("jaiph usage: unknown backend is a usage error", async () => {
  const err: string[] = [];
  const orig = process.stderr.write;
  process.stderr.write = ((c: string | Uint8Array) => (err.push(String(c)), true)) as typeof process.stderr.write;
  try {
    assert.equal(await runUsage(["--json", "--backend", "gpt"], envWith({})), 1);
  } finally {
    process.stderr.write = orig;
  }
  assert.equal(err.join(""), 'jaiph usage: --backend must be one of claude, cursor, codex, got "gpt"\n');
});

test("parseClaudeUsage reads the multi-line bar layout too", () => {
  const text =
    "Current session\n ████   14% used\n Resets 5pm (UTC)\n\nCurrent week (all models)\n ██ 8% used\n Resets Dec 18, 9am (UTC)\n";
  assert.deepEqual(parseClaudeUsage(text, NOW), { quota: { session: 14, week: 8 }, resets_at: "2026-12-12T17:00:00Z" });
  assert.deepEqual(parseClaudeUsage("no usage here", NOW), { quota: { session: null, week: null }, resets_at: null });
});
