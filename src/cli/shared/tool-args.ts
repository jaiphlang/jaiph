import type { McpToolSpec } from "./mcp-tools";

/**
 * Outcome of validating a raw argument object against a tool's declared params.
 * `ok` carries the narrowed `Record<string, string>`; a failure names the
 * offending keys so each transport can format its own error (HTTP 400 for REST,
 * JSON-RPC -32602 for MCP) without duplicating the detection logic.
 */
export type ToolArgsResult =
  | { ok: true; args: Record<string, string> }
  | { ok: false; kind: "missing" | "unexpected"; names: string[] };

/**
 * The one param-validation rule shared by the REST create-run endpoint and the
 * MCP `tools/call` handler: every declared param must be present as a string
 * (`missing`), and no key outside the declared set is allowed (`unexpected`).
 * Mirrors the `-32602` / HTTP 400 contract; callers format the message text.
 */
export function validateToolArgs(spec: McpToolSpec, raw: Record<string, unknown>): ToolArgsResult {
  const missing = spec.params.filter((p) => typeof raw[p] !== "string");
  if (missing.length > 0) return { ok: false, kind: "missing", names: missing };
  const unexpected = Object.keys(raw).filter((k) => !spec.params.includes(k));
  if (unexpected.length > 0) return { ok: false, kind: "unexpected", names: unexpected };
  const args: Record<string, string> = {};
  for (const p of spec.params) args[p] = raw[p] as string;
  return { ok: true, args };
}
