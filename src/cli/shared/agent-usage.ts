// Plan usage of the agent credential this process runs with, for
// `jaiph usage` and `GET /usage` on `jaiph serve`. One reading per backend:
//  - claude, stored login: `claude -p "/usage"`, parsed for the session and
//    weekly percentages and the session reset time;
//  - claude with an API key or `setup-token` token: one `GET /v1/models`
//    (such a credential cannot read plan usage, so quota stays null);
//  - cursor: `cursor-agent models` succeeding;
//  - codex: one `GET /v1/models` with the key.
// A reading never carries a credential value or the name of the variable that
// holds one (see `cleanError`).
import { spawn } from "node:child_process";
import {
  BACKEND_CREDENTIAL_KEYS,
  defaultAgentBackend,
  killProcessTree,
  parseResetText,
  redactCredentials,
  scrubPromptEnv,
  type AgentBackend,
} from "../../runtime";

export interface AgentUsage {
  backend: AgentBackend;
  logged_in: boolean;
  /** Percent used, as the backend reports it; null when it reports none. */
  quota: { session: number | null; week: number | null };
  /** Session reset time (ISO 8601), when the backend reports one. */
  resets_at: string | null;
  error: string | null;
}

export const AGENT_BACKENDS: readonly AgentBackend[] = ["claude", "cursor", "codex"];

/** Per-backend time limit for one reading (ms). */
export const USAGE_TIMEOUT_MS: Record<AgentBackend, number> = { claude: 120_000, cursor: 60_000, codex: 60_000 };

const MAX_CAPTURE = 64 * 1024;
const MAX_ERROR_LEN = 300;
const ANTHROPIC_API = "https://api.anthropic.com";
const CODEX_API = "https://api.openai.com/v1/chat/completions";

export function parseAgentBackend(raw: string | undefined): AgentBackend | null {
  return AGENT_BACKENDS.find((b) => b === raw) ?? null;
}

/**
 * The backend a prompt would use: `JAIPH_AGENT_BACKEND`, else the entry config,
 * else the default (`claude`, or `cursor` when an agent command is set).
 */
export function defaultUsageBackend(env: NodeJS.ProcessEnv, configBackend?: string, configCommand?: string): AgentBackend {
  return (
    parseAgentBackend(env.JAIPH_AGENT_BACKEND) ??
    parseAgentBackend(configBackend) ??
    defaultAgentBackend(env.JAIPH_AGENT_COMMAND || configCommand)
  );
}

type Outcome =
  | { kind: "done"; http: boolean; status: number; text: string }
  | { kind: "timeout" }
  | { kind: "failed"; message: string };

/** Run a command with a time limit; on timeout the whole process group is killed. */
function runCommand(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Outcome> {
  return new Promise((resolve) => {
    let text = "";
    let settled = false;
    const settle = (o: Outcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(o);
    };
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const collect = (chunk: Buffer): void => {
      if (text.length < MAX_CAPTURE) text += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => {
      if (child.pid !== undefined) killProcessTree(child.pid, "SIGKILL");
      settle({ kind: "timeout" });
    }, timeoutMs);
    child.on("error", (err: NodeJS.ErrnoException) =>
      settle({ kind: "failed", message: err.code === "ENOENT" ? `${command} command not found` : err.message }),
    );
    child.on("close", (code) => settle({ kind: "done", http: false, status: code ?? 1, text }));
  });
}

/** One GET with a time limit; resolves to the HTTP status (the body is never read into a reading). */
async function httpGet(url: string, headers: Record<string, string>, timeoutMs: number): Promise<Outcome> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return { kind: "done", http: true, status: res.status, text: "" };
  } catch (err) {
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") return { kind: "timeout" };
    return { kind: "failed", message: `could not reach ${new URL(url).host}` };
  }
}

function reading(backend: AgentBackend, loggedIn: boolean, error: string | null): AgentUsage {
  return { backend, logged_in: loggedIn, quota: { session: null, week: null }, resets_at: null, error };
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0]?.trim() || "no output";
}

/** Shared outcome → reading for the checks that only prove the credential works. */
function authReading(backend: AgentBackend, what: string, o: Outcome, timeoutMs: number): AgentUsage {
  if (o.kind === "timeout") return reading(backend, false, `${what} timed out after ${timeoutMs / 1000}s`);
  if (o.kind === "failed") return reading(backend, false, o.message);
  const ok = o.http ? o.status >= 200 && o.status < 300 : o.status === 0;
  if (ok) return reading(backend, true, null);
  const detail = o.http ? `HTTP ${o.status}` : `exit status ${o.status}: ${firstLine(o.text)}`;
  return reading(backend, false, `${what} failed (${detail})`);
}

/** Percent used in the section that starts at `label` ("Current session: 23% used"). */
function percentAfter(text: string, label: RegExp): number | null {
  const m = new RegExp(`${label.source}[^%\\n]*?(?:\\n[^%\\n]*?)?(\\d{1,3})%\\s*used`, "i").exec(text);
  return m ? Number(m[1]) : null;
}

/** Parse `claude -p "/usage"` text. Exported for unit tests. */
export function parseClaudeUsage(text: string, nowMs: number): Pick<AgentUsage, "quota" | "resets_at"> {
  const session = percentAfter(text, /Current session/);
  const week = percentAfter(text, /Current week \(all models\)/);
  const start = text.search(/Current session/i);
  let resetsAt: string | null = null;
  if (start >= 0) {
    const rest = text.slice(start);
    const next = rest.slice(1).search(/Current /i);
    resetsAt = parseResetText(next >= 0 ? rest.slice(0, next + 1) : rest, nowMs) ?? null;
  }
  return { quota: { session, week }, resets_at: resetsAt };
}

function nonEmpty(v: string | undefined): string | undefined {
  return v && v.length > 0 ? v : undefined;
}

/** The env a backend command runs with: what a prompt agent gets, minus empty credentials. */
function agentEnv(env: NodeJS.ProcessEnv, backend: AgentBackend): NodeJS.ProcessEnv {
  const out = scrubPromptEnv(env, backend);
  for (const key of BACKEND_CREDENTIAL_KEYS[backend]) if (!nonEmpty(out[key])) delete out[key];
  return out;
}

async function readClaude(env: NodeJS.ProcessEnv, timeoutMs: number, nowMs: number): Promise<AgentUsage> {
  const apiKey = nonEmpty(env.ANTHROPIC_API_KEY);
  const token = nonEmpty(env.CLAUDE_CODE_OAUTH_TOKEN);
  if (apiKey || token) {
    const base = (nonEmpty(env.ANTHROPIC_BASE_URL) ?? ANTHROPIC_API).replace(/\/+$/, "");
    const auth: Record<string, string> = apiKey
      ? { "x-api-key": apiKey }
      : { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" };
    const o = await httpGet(`${base}/v1/models`, { ...auth, "anthropic-version": "2023-06-01" }, timeoutMs);
    return authReading("claude", "checking the claude credential", o, timeoutMs);
  }
  const o = await runCommand("claude", ["-p", "/usage"], agentEnv(env, "claude"), timeoutMs);
  if (o.kind !== "done" || o.status !== 0) return authReading("claude", 'claude -p "/usage"', o, timeoutMs);
  const parsed = parseClaudeUsage(o.text, nowMs);
  if (parsed.quota.session === null) {
    return reading(
      "claude",
      false,
      `claude -p "/usage" printed no "Current session: N% used" line (is claude logged in with a subscription?): ${firstLine(o.text)}`,
    );
  }
  return { backend: "claude", logged_in: true, ...parsed, error: null };
}

async function readCodex(env: NodeJS.ProcessEnv, timeoutMs: number): Promise<AgentUsage> {
  const key = nonEmpty(env.OPENAI_API_KEY);
  if (!key) return reading("codex", false, "no codex API key is set");
  const chatUrl = nonEmpty(env.JAIPH_CODEX_API_URL) ?? CODEX_API;
  const modelsUrl = /\/chat\/completions\/?$/.test(chatUrl)
    ? chatUrl.replace(/\/chat\/completions\/?$/, "/models")
    : new URL("/v1/models", chatUrl).toString();
  const o = await httpGet(modelsUrl, { authorization: `Bearer ${key}` }, timeoutMs);
  return authReading("codex", "checking the codex credential", o, timeoutMs);
}

/**
 * Keep a reading's error free of secrets: redact every credential value in
 * `env` (and its encodings), replace credential variable names, then bound it.
 * Redaction runs before the cut so a cut never splits a value past redaction.
 */
function cleanError(text: string | null, env: NodeJS.ProcessEnv): string | null {
  if (text === null) return null;
  let out = redactCredentials(text, env);
  for (const key of Object.values(BACKEND_CREDENTIAL_KEYS).flat()) out = out.split(key).join("[credential]");
  return out.length > MAX_ERROR_LEN ? `${out.slice(0, MAX_ERROR_LEN)}…` : out;
}

export interface UsageReadOptions {
  /** Override the per-backend time limit (tests). */
  timeoutMs?: number;
  nowMs?: number;
}

/** Read the usage of `backend`'s credential in `env`. Never throws. */
export async function readAgentUsage(
  backend: AgentBackend,
  env: NodeJS.ProcessEnv,
  opts: UsageReadOptions = {},
): Promise<AgentUsage> {
  const timeoutMs = opts.timeoutMs ?? USAGE_TIMEOUT_MS[backend];
  let r: AgentUsage;
  if (backend === "claude") r = await readClaude(env, timeoutMs, opts.nowMs ?? Date.now());
  else if (backend === "codex") r = await readCodex(env, timeoutMs);
  else {
    const o = await runCommand("cursor-agent", ["models"], agentEnv(env, "cursor"), timeoutMs);
    r = authReading("cursor", "cursor-agent models", o, timeoutMs);
  }
  return { ...r, error: cleanError(r.error, env) };
}
