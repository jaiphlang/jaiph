import { filterTerminalText } from "../../runtime";

// `buildStepDisplayParamPairs` moved into the runtime (the kernel emits these
// pairs on every managed step); re-exported through the runtime public entry so
// CLI callers keep a single import site without the runtime reaching up into CLI.
export { buildStepDisplayParamPairs } from "../../runtime";

const MAX_PARAM_VALUE_DISPLAY = 32;

/** Strip key= prefix from value using the known key name. */
function stripKnownKeyPrefix(key: string, value: string): string {
  const prefix = key + "=";
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/** Collapse all whitespace (newlines, tabs, multiple spaces) into a single space and trim. */
export function normalizeParamValue(v: string): string {
  return v.replace(/\s+/g, " ").trim();
}

/** Map display key: argN → N, keep numeric keys as-is (no $ prefix), named keys unchanged. */
function displayKey(k: string): string {
  const argMatch = k.match(/^arg(\d+)$/);
  if (argMatch) return argMatch[1];
  return k;
}

/** Format params as key="value" pairs. Positional keys (argN or numeric) show as N="value". */
export function formatNamedParamsForDisplay(params: Array<[string, string]>, options?: { capTotalLength?: number }): string {
  const entries = params
    .map(([k, v]) => [k, stripKnownKeyPrefix(k, v)] as const)
    .filter(([, v]) => v.trim() !== "");
  if (entries.length === 0) return "";
  // Renumber positional (argN / numeric) keys sequentially after filtering.
  const allPositional = entries.every(([k]) => /^arg\d+$/.test(k) || /^[1-9]\d*$/.test(k));
  let positionalSeq = 1;
  const parts = entries.map(([k, v]) => {
    // Param values are model / caller text rendered on the operator's terminal;
    // strip terminal control sequences before collapsing and truncating them.
    const normalized = normalizeParamValue(filterTerminalText(v));
    const visible =
      normalized.length > MAX_PARAM_VALUE_DISPLAY ? `${normalized.slice(0, MAX_PARAM_VALUE_DISPLAY)}...` : normalized;
    const escaped = visible.replace(/\\/g, "\\\\");
    const isPositional = /^arg\d+$/.test(k) || /^[1-9]\d*$/.test(k);
    const key = allPositional && isPositional ? String(positionalSeq++) : displayKey(k);
    return `${key}="${escaped}"`;
  });
  let result = ` (${parts.join(", ")})`;
  const cap = options?.capTotalLength;
  if (typeof cap === "number" && result.length > cap) {
    result = result.slice(0, cap - 3) + "...";
  }
  return result;
}
