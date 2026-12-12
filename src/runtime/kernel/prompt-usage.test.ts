import test from "node:test";
import assert from "node:assert/strict";
import { chatCompletionsUsage, resultEventUsage, sumPromptUsage } from "./prompt-usage";

test("resultEventUsage: claude result event → usage + cost_usd", () => {
  assert.deepEqual(
    resultEventUsage({
      type: "result",
      total_cost_usd: 0.0123,
      usage: {
        input_tokens: 12,
        output_tokens: 5,
        cache_read_input_tokens: 15000,
        cache_creation_input_tokens: 340,
        service_tier: "standard",
      },
    }),
    {
      usage: { input_tokens: 12, output_tokens: 5, cache_read_tokens: 15000, cache_write_tokens: 340 },
      cost_usd: 0.0123,
    },
  );
});

test("resultEventUsage: cursor camelCase usage, no cost", () => {
  assert.deepEqual(
    resultEventUsage({ type: "result", usage: { inputTokens: 3, outputTokens: 4 } }),
    { usage: { input_tokens: 3, output_tokens: 4 } },
  );
});

test("resultEventUsage: nothing reported → undefined; junk values are dropped", () => {
  assert.equal(resultEventUsage({ type: "result", result: "hi" }), undefined);
  assert.equal(resultEventUsage({ type: "result", usage: { input_tokens: "12", output_tokens: -1 } }), undefined);
  assert.deepEqual(resultEventUsage({ type: "result", total_cost_usd: 0 }), { cost_usd: 0 });
});

test("chatCompletionsUsage: cached prompt tokens move to cache_read_tokens; no cost", () => {
  assert.deepEqual(
    chatCompletionsUsage({ prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 64 } }),
    { usage: { input_tokens: 36, output_tokens: 7, cache_read_tokens: 64 } },
  );
  assert.deepEqual(chatCompletionsUsage({ prompt_tokens: 9, completion_tokens: 2 }), {
    usage: { input_tokens: 9, output_tokens: 2 },
  });
  assert.equal(chatCompletionsUsage(null), undefined);
  assert.equal(chatCompletionsUsage({}), undefined);
});

test("sumPromptUsage: sums per field, keeps fields either side reported", () => {
  assert.deepEqual(
    sumPromptUsage(
      { usage: { input_tokens: 1, output_tokens: 2 }, cost_usd: 0.1 },
      { usage: { input_tokens: 10, cache_read_tokens: 5 }, cost_usd: 0.2 },
    ),
    { usage: { input_tokens: 11, output_tokens: 2, cache_read_tokens: 5 }, cost_usd: 0.3 },
  );
  assert.deepEqual(sumPromptUsage(undefined, { cost_usd: 1 }), { cost_usd: 1 });
  assert.deepEqual(sumPromptUsage({ cost_usd: 1 }, undefined), { cost_usd: 1 });
  assert.equal(sumPromptUsage(undefined, undefined), undefined);
});
