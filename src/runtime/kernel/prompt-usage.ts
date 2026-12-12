import type { PromptUsage, TokenUsage } from "./prompt-config";

// Token usage and cost a prompt backend reports, normalized for `PROMPT_END`
// (`usage` / `cost_usd`). A field is set only when the backend reported it, so
// "not reported" never reads as zero. `input_tokens` excludes cache reads and
// writes on every backend, matching the Anthropic usage block.

function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function firstCount(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const n = count(obj[key]);
    if (n !== undefined) return n;
  }
  return undefined;
}

function build(tokens: TokenUsage, cost: number | undefined): PromptUsage | undefined {
  const usage: TokenUsage = {};
  for (const [k, v] of Object.entries(tokens) as Array<[keyof TokenUsage, number | undefined]>) {
    if (v !== undefined) usage[k] = v;
  }
  const out: PromptUsage = {};
  if (Object.keys(usage).length > 0) out.usage = usage;
  if (cost !== undefined) out.cost_usd = cost;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Usage from a stream-json terminal `result` event. Claude writes the Anthropic
 * snake_case block plus `total_cost_usd`; cursor-agent, when it reports usage,
 * writes camelCase keys and no cost.
 */
export function resultEventUsage(obj: Record<string, unknown>): PromptUsage | undefined {
  const raw = obj.usage;
  const u = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return build(
    {
      input_tokens: firstCount(u, ["input_tokens", "inputTokens"]),
      output_tokens: firstCount(u, ["output_tokens", "outputTokens"]),
      cache_read_tokens: firstCount(u, ["cache_read_input_tokens", "cacheReadTokens"]),
      cache_write_tokens: firstCount(u, ["cache_creation_input_tokens", "cacheWriteTokens"]),
    },
    count(obj.total_cost_usd),
  );
}

/**
 * Usage from a Chat Completions `usage` object. `prompt_tokens` includes cached
 * tokens, so the cached part moves to `cache_read_tokens`. No cost is reported.
 */
export function chatCompletionsUsage(raw: unknown): PromptUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const details = u.prompt_tokens_details;
  const cached =
    details && typeof details === "object" ? count((details as Record<string, unknown>).cached_tokens) : undefined;
  const prompt = count(u.prompt_tokens);
  return build(
    {
      input_tokens: prompt !== undefined && cached !== undefined ? Math.max(0, prompt - cached) : prompt,
      output_tokens: count(u.completion_tokens),
      cache_read_tokens: cached,
    },
    undefined,
  );
}

function add(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined ? b : b === undefined ? a : a + b;
}

/** Sum two attempts' usage; a field is present when either attempt reported it. */
export function sumPromptUsage(a: PromptUsage | undefined, b: PromptUsage | undefined): PromptUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  const ua = a.usage ?? {};
  const ub = b.usage ?? {};
  const cost = add(a.cost_usd, b.cost_usd);
  return build(
    {
      input_tokens: add(ua.input_tokens, ub.input_tokens),
      output_tokens: add(ua.output_tokens, ub.output_tokens),
      cache_read_tokens: add(ua.cache_read_tokens, ub.cache_read_tokens),
      cache_write_tokens: add(ua.cache_write_tokens, ub.cache_write_tokens),
    },
    // Float sums drift (0.1 + 0.2); round to a billionth of a dollar.
    cost === undefined ? undefined : Math.round(cost * 1e9) / 1e9,
  );
}
