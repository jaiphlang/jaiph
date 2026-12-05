// Test-mode mock response and dispatch helpers.

/**
 * Process-local queue of sequential prompt responses, populated from the JSON
 * env var on first call and consumed in order. Re-seeds when the JSON changes
 * (different test block / different workflow run).
 */
let cachedResponsesJson = "";
let responsesQueue: MockResponse[] = [];

/**
 * A queued sequential mock response and the source line of its `mock prompt`
 * step. The test runner emits the line so a typed prompt's returns-check failure
 * can name where the mock was written (`mock prompt at line N: …`); `line` is
 * absent when the queue was set as a bare `["…"]` string array.
 */
export type MockResponse = { response: string; line?: number };

/**
 * Reset the process-local response queue so the next `consumeNextMockResponse`
 * re-seeds from the env var even when the JSON string is unchanged. Called at
 * each run boundary so two runs sharing identical `JAIPH_MOCK_RESPONSES_JSON`
 * do not share (and exhaust) a single queue — an exhausted queue silently falls
 * through to the real backend, whose transport-failure backoff then hangs the
 * run for hours.
 */
export function resetMockResponses(): void {
  cachedResponsesJson = "";
  responsesQueue = [];
}

/**
 * Take the next sequential mock response and its source line. Returns null when
 * the queue is empty. The JSON is either the line-tagged form `[{ "response":
 * "…", "line": N }]` emitted by the test runner or a bare `["…"]` array (used by
 * some unit/e2e tests); a bare string element carries no line.
 */
export function consumeNextMockResponse(json: string): MockResponse | null {
  if (json !== cachedResponsesJson) {
    cachedResponsesJson = json;
    try {
      const parsed = JSON.parse(json) as Array<string | MockResponse>;
      responsesQueue = parsed.map((r) => (typeof r === "string" ? { response: r } : r));
    } catch {
      process.stderr.write("jaiph: invalid JAIPH_MOCK_RESPONSES_JSON\n");
      return null;
    }
  }
  return responsesQueue.shift() ?? null;
}

/**
 * Serialised arm form passed via JAIPH_MOCK_PROMPT_ARMS_JSON. `line` is the
 * source line of the enclosing `mock prompt { … }` block, carried so a typed
 * prompt's returns-check failure can name where the mock was written.
 */
export type MockPromptArm =
  | { kind: "string"; pattern: string; response: string; line?: number }
  | { kind: "regex"; pattern: string; response: string; line?: number }
  | { kind: "wildcard"; response: string; line?: number };

/**
 * Match a prompt against the arms (in order), returning the first matching
 * response and its source line. If no arm matches and no wildcard is present,
 * returns status=1 with a clear stderr.
 */
export function dispatchMockArms(
  promptText: string,
  arms: MockPromptArm[],
): { response: string; status: number; line?: number } {
  for (const arm of arms) {
    if (arm.kind === "string") {
      if (promptText === arm.pattern) return { response: arm.response, status: 0, line: arm.line };
    } else if (arm.kind === "regex") {
      try {
        if (new RegExp(arm.pattern).test(promptText)) return { response: arm.response, status: 0, line: arm.line };
      } catch {
        // invalid regex — fall through to next arm
      }
    } else {
      return { response: arm.response, status: 0, line: arm.line };
    }
  }
  process.stderr.write(
    `jaiph: no mock matched prompt (no branch matched). Prompt preview: ${promptText.slice(0, 80)}...\n`,
  );
  return { response: "", status: 1 };
}
