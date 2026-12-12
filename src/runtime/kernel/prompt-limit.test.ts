import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  detectClaudeUsageLimit,
  detectCodexUsageLimit,
  mergeUsageLimit,
  parseResetText,
  usageLimitMessage,
} from "./prompt-limit";

const NOW = Date.parse("2026-12-12T10:00:00Z");

describe("detectClaudeUsageLimit", () => {
  it("is_error result with the epoch form carries resets_at", () => {
    const line = JSON.stringify({ type: "result", is_error: true, result: "Claude AI usage limit reached|1798761600" });
    assert.deepEqual(detectClaudeUsageLimit(line, NOW), { resetsAt: "2027-01-01T00:00:00Z" });
  });

  it("is_error result without a reset time has no resets_at", () => {
    const line = JSON.stringify({ type: "result", is_error: true, result: "API Error: 429 rate_limit_error" });
    assert.deepEqual(detectClaudeUsageLimit(line, NOW), { resetsAt: undefined });
  });

  it("a successful result that mentions rate limits is not a limit", () => {
    const line = JSON.stringify({ type: "result", is_error: false, result: "I added rate limit handling." });
    assert.equal(detectClaudeUsageLimit(line, NOW), null);
  });

  it("model text deltas never count", () => {
    const line = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "usage limit reached" } },
    });
    assert.equal(detectClaudeUsageLimit(line, NOW), null);
  });

  it("assistant message flagged rate_limit parses a wall-clock reset in its zone", () => {
    const line = JSON.stringify({
      type: "assistant",
      error: "rate_limit",
      message: { content: [{ type: "text", text: "You've hit your limit · resets 3pm (Europe/Warsaw)" }] },
    });
    // 10:00Z is 11:00 in Warsaw (CET, +1); 15:00 Warsaw is 14:00Z the same day.
    assert.deepEqual(detectClaudeUsageLimit(line, NOW), { resetsAt: "2026-12-12T14:00:00Z" });
  });

  it("rejected rate_limit_event carries resetsAt epoch seconds", () => {
    const line = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1798761600 } });
    assert.deepEqual(detectClaudeUsageLimit(line, NOW), { resetsAt: "2027-01-01T00:00:00Z" });
    const allowed = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning" } });
    assert.equal(detectClaudeUsageLimit(allowed, NOW), null);
  });

  it("a non-JSON stderr line naming the limit counts", () => {
    assert.deepEqual(detectClaudeUsageLimit("Claude AI usage limit reached|1798761600", NOW), {
      resetsAt: "2027-01-01T00:00:00Z",
    });
    assert.equal(detectClaudeUsageLimit("Error: connection reset", NOW), null);
  });
});

describe("parseResetText", () => {
  it("rolls a past wall-clock time to the next day", () => {
    assert.equal(parseResetText("limit will reset at 9am (UTC)", NOW), "2026-12-13T09:00:00Z");
  });

  it("takes an ISO timestamp verbatim", () => {
    assert.equal(parseResetText("resets 2026-12-12T18:30:00+01:00", NOW), "2026-12-12T17:30:00Z");
  });

  it("unknown zone yields no reset time", () => {
    assert.equal(parseResetText("resets 3pm (Mars/Olympus)", NOW), undefined);
  });
});

describe("mergeUsageLimit", () => {
  it("keeps the first detection and fills a missing reset time", () => {
    assert.deepEqual(mergeUsageLimit({}, { resetsAt: "2027-01-01T00:00:00Z" }), { resetsAt: "2027-01-01T00:00:00Z" });
    assert.deepEqual(mergeUsageLimit({ resetsAt: "a" }, { resetsAt: "b" }), { resetsAt: "a" });
    assert.equal(mergeUsageLimit(undefined, null), undefined);
  });
});

describe("detectCodexUsageLimit", () => {
  const quota = JSON.stringify({ error: { message: "You exceeded your current quota", type: "insufficient_quota", code: "insufficient_quota" } });

  it("429 quota with retry-after seconds", () => {
    assert.deepEqual(detectCodexUsageLimit(429, quota, { "retry-after": "120" }, NOW), { resetsAt: "2026-12-12T10:02:00Z" });
  });

  it("429 with an HTTP-date retry-after", () => {
    assert.deepEqual(
      detectCodexUsageLimit(429, quota, { "retry-after": "Sat, 12 Dec 2026 11:00:00 GMT" }, NOW),
      { resetsAt: "2026-12-12T11:00:00Z" },
    );
  });

  it("429 rate limit with x-ratelimit-reset-* takes the later reset", () => {
    const body = JSON.stringify({ error: { message: "Rate limit reached", code: "rate_limit_exceeded" } });
    assert.deepEqual(
      detectCodexUsageLimit(429, body, { "x-ratelimit-reset-requests": "1s", "x-ratelimit-reset-tokens": "6m0s" }, NOW),
      { resetsAt: "2026-12-12T10:06:00Z" },
    );
  });

  it("429 without headers has no reset time", () => {
    assert.deepEqual(detectCodexUsageLimit(429, quota, {}, NOW), { resetsAt: undefined });
  });

  it("non-429 or a non-limit body is not a limit", () => {
    assert.equal(detectCodexUsageLimit(500, quota, {}, NOW), null);
    assert.equal(detectCodexUsageLimit(429, "not json", {}, NOW), null);
    assert.equal(detectCodexUsageLimit(429, JSON.stringify({ error: { message: "server overloaded" } }), {}, NOW), null);
  });
});

describe("usageLimitMessage", () => {
  it("names the backend and the reset time when known", () => {
    assert.equal(usageLimitMessage("claude", { resetsAt: "2027-01-01T00:00:00Z" }), "prompt usage limit reached (claude); resets at 2027-01-01T00:00:00Z");
    assert.equal(usageLimitMessage("codex", {}), "prompt usage limit reached (codex)");
  });
});
