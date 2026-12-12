// Usage-limit detection for the agent backends. A usage limit (a plan quota or
// rate limit on the account) fails every retry the same way until it resets,
// so the runtime ends such a prompt with `PROMPT_END` status `limit` instead of
// running the transport-retry backoff. Pure functions: the backends feed them
// stream lines / HTTP responses and carry the result back to the runtime.

import type { UsageLimit } from "./prompt-config";

const LIMIT_TEXT = /usage limit|rate[ _-]?limit|hit your limit|limit reached|quota/i;

function toIso(ms: number): string | undefined {
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** UTC offset (ms) of `timeZone` at instant `ms`. Throws on an unknown zone. */
function zoneOffsetMs(ms: number, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(ms));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Reset time from a limit message: `…limit reached|<epoch seconds>`, an ISO 8601
 * timestamp, or a wall-clock `resets 3pm (Europe/Warsaw)` / `reset at 3:30pm`
 * (the next such time in that zone, or the host zone when none is given).
 */
export function parseResetText(text: string, nowMs: number = Date.now()): string | undefined {
  const epoch = /\|\s*(\d{10})\b/.exec(text);
  if (epoch) return toIso(Number(epoch[1]) * 1000);
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/.exec(text);
  if (iso) return toIso(Date.parse(iso[0]));
  const clock = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!clock) return undefined;
  let hour = Number(clock[1]) % 12;
  if (clock[3]!.toLowerCase() === "pm") hour += 12;
  const minute = Number(clock[2] ?? 0);
  const zone = clock[4]?.trim();
  try {
    const local = new Date(nowMs + zoneOffsetMs(nowMs, zone));
    const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute);
    let at = wall - zoneOffsetMs(wall, zone);
    if (at <= nowMs) at = wall + 86_400_000 - zoneOffsetMs(wall + 86_400_000, zone);
    return toIso(at);
  } catch {
    return undefined; // unknown time zone
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && typeof (b as Record<string, unknown>).text === "string" ? (b as Record<string, string>).text : ""))
    .join("");
}

/**
 * Inspect one line of the claude CLI's merged stdout/stderr. Only error-shaped
 * output counts — an `is_error` result, an assistant message flagged
 * `error: "rate_limit"`, a `rate_limit_event` with status `rejected`, or a
 * non-JSON (stderr) line — so a model answer that merely mentions rate limits
 * is never mistaken for one.
 */
export function detectClaudeUsageLimit(line: string, nowMs: number = Date.now()): UsageLimit | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return LIMIT_TEXT.test(trimmed) ? { resetsAt: parseResetText(trimmed, nowMs) } : null;
  }
  if (!obj || typeof obj !== "object") return null;
  if (obj.type === "rate_limit_event") {
    const info = obj.rate_limit_info as Record<string, unknown> | undefined;
    if (info?.status !== "rejected") return null;
    return { resetsAt: typeof info.resetsAt === "number" ? toIso(info.resetsAt * 1000) : undefined };
  }
  if (obj.type === "result" && obj.is_error === true && typeof obj.result === "string" && LIMIT_TEXT.test(obj.result)) {
    return { resetsAt: parseResetText(obj.result, nowMs) };
  }
  if (obj.type === "assistant" && obj.error === "rate_limit") {
    const message = obj.message as Record<string, unknown> | undefined;
    return { resetsAt: parseResetText(textOf(message?.content), nowMs) };
  }
  return null;
}

/** Combine detections across lines: the first detection wins, a later reset time fills a gap. */
export function mergeUsageLimit(prev: UsageLimit | undefined, next: UsageLimit | null): UsageLimit | undefined {
  if (!next) return prev;
  if (!prev) return next;
  return prev.resetsAt ? prev : { resetsAt: next.resetsAt };
}

/** `6m0s`, `1.5s`, `20ms`, `1h2m` (OpenAI `x-ratelimit-reset-*`) → ms. */
function parseDurationMs(value: string): number | undefined {
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let matched = "";
  for (let m = re.exec(value); m; m = re.exec(value)) {
    const n = Number(m[1]);
    total += m[2] === "h" ? n * 3_600_000 : m[2] === "m" ? n * 60_000 : m[2] === "s" ? n * 1000 : n;
    matched += m[0];
  }
  return matched.length > 0 && matched === value.trim() ? total : undefined;
}

/**
 * Codex (Chat Completions) usage limit: HTTP 429 whose error body names a quota
 * or rate limit. The reset time comes from `retry-after` (seconds or HTTP date),
 * `retry-after-ms`, or the later of `x-ratelimit-reset-requests` /
 * `x-ratelimit-reset-tokens`.
 */
export function detectCodexUsageLimit(
  statusCode: number | undefined,
  body: string,
  headers: Record<string, string | string[] | undefined>,
  nowMs: number = Date.now(),
): UsageLimit | null {
  if (statusCode !== 429) return null;
  let err: Record<string, unknown> | undefined;
  try {
    err = (JSON.parse(body) as Record<string, unknown>).error as Record<string, unknown> | undefined;
  } catch {
    return null;
  }
  if (!err || typeof err !== "object") return null;
  const fields = [err.code, err.type, err.message].filter((v): v is string => typeof v === "string");
  if (!fields.some((f) => LIMIT_TEXT.test(f))) return null;
  const header = (name: string): string | undefined => {
    const v = headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  const retryAfterMs = header("retry-after-ms");
  if (retryAfterMs && /^\d+(\.\d+)?$/.test(retryAfterMs.trim())) {
    return { resetsAt: toIso(nowMs + Number(retryAfterMs)) };
  }
  const retryAfter = header("retry-after")?.trim();
  if (retryAfter) {
    if (/^\d+(\.\d+)?$/.test(retryAfter)) return { resetsAt: toIso(nowMs + Number(retryAfter) * 1000) };
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return { resetsAt: toIso(date) };
  }
  const resets = ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]
    .map((h) => { const v = header(h); return v ? parseDurationMs(v) : undefined; })
    .filter((v): v is number => v !== undefined);
  return { resetsAt: resets.length > 0 ? toIso(nowMs + Math.max(...resets)) : undefined };
}

/** The failure text a script / `catch` sees for a usage-limited prompt. */
export function usageLimitMessage(backend: string, limit: UsageLimit): string {
  return `prompt usage limit reached (${backend})${limit.resetsAt ? `; resets at ${limit.resetsAt}` : ""}`;
}
