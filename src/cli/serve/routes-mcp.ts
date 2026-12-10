import { MAX_BODY_BYTES, errorResponse, unsupportedMediaType, type Route, type ServeContext } from "./serve-context";
import { isJsonContentType, safeJsonObject } from "./http-util";
import type { McpHttpScope } from "../shared/mcp-server";
import type { Capability } from "./auth";
import type { ServeRequest, ServeResponse } from "./types";

/**
 * `POST /mcp`: MCP Streamable HTTP, one JSON-RPC message per request, over the
 * shared {@link ServeContext.mcp} engine — so `tools/call` runs the exact same
 * run registry, concurrency cap, and cancellation as the REST API. `capability:
 * "mcp"` means the dispatcher authenticates but defers the per-method capability
 * check to {@link handleMcp}, which returns JSON-RPC errors (not HTTP 403).
 */
export const mcpRoutes: Route[] = [
  // Any method: handleMcp answers non-POST with the transport-spec 405 itself.
  { method: "*", pattern: /^\/mcp$/, capability: "mcp", handle: handleMcp },
];

/**
 * Response shape: a message carrying no reply (a notification) settles as `202
 * Accepted` with no body. A request gets its reply either as a single
 * `application/json` object or, when the client offers `text/event-stream` for a
 * `tools/call`, as an SSE stream carrying `notifications/progress` then the
 * result. A GET/DELETE gets `405` (no server-initiated stream is offered here),
 * matching the transport spec.
 */
async function handleMcp(ctx: ServeContext, req: ServeRequest): Promise<ServeResponse> {
  if (req.method !== "POST") {
    return {
      status: 405,
      headers: { allow: "POST", "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "use POST for MCP Streamable HTTP" },
      }),
    };
  }
  // Same simple-request defense as REST: `POST /mcp` must be application/json.
  if (!isJsonContentType(req.headers["content-type"])) {
    return unsupportedMediaType();
  }
  if (req.bodyTooLarge) {
    return errorResponse(413, "E_BODY_TOO_LARGE", `request body exceeds ${MAX_BODY_BYTES} bytes`);
  }

  // Trim and parse ONCE, then feed the engine the exact same trimmed text. The
  // engine's own parse runs `JSON.parse(line.trim())`, and `String.trim()`
  // strips bytes `JSON.parse` rejects as whitespace (U+FEFF BOM, U+00A0, U+000B,
  // U+2028, …). Deciding the required capability from an untrimmed parse while
  // the engine ran the trimmed text let a BOM/NBSP-padded body skip the auth
  // gate yet still execute; sharing one trimmed string closes that split.
  const trimmed = req.body.trim();
  const parsed = safeJsonObject(trimmed);
  if (parsed === null) {
    // Not a JSON object: answer a JSON-RPC parse error and never touch the engine.
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error: invalid JSON" } }),
    };
  }
  const requestId = "id" in parsed && "method" in parsed ? parsed.id : undefined;
  const method = typeof parsed.method === "string" ? parsed.method : undefined;
  const wantsSse = (req.headers["accept"] ?? "").includes("text/event-stream");

  // Authorize the two capability-bearing MCP methods before doing any work:
  // `tools/call` needs `invoke`, `tools/list` needs `inspect`. An
  // insufficiently-scoped principal gets a JSON-RPC error and nothing spawns.
  const { principal } = ctx.current();
  const requiredCap: Capability | undefined =
    method === "tools/call" ? "invoke" : method === "tools/list" ? "inspect" : undefined;
  if (requiredCap && !principal.capabilities.has(requiredCap)) {
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId ?? null,
        error: { code: -32003, message: `not authorized: the principal lacks the "${requiredCap}" capability` },
      }),
    };
  }

  // Per-request MCP scope: isolates every `tools/call` under a server-generated
  // key (two calls sharing a client id stay independent) and scopes a
  // `notifications/cancelled` to this principal + its `cancel` capability — so one
  // principal can never cancel another's call, and an unscoped id can never reach
  // a run it does not own.
  const scope: McpHttpScope = {
    owner: principal.subject,
    canCancel: principal.capabilities.has("cancel"),
    canInspect: principal.capabilities.has("inspect"),
  };

  // A tools/call may emit progress; stream it as SSE when the client offers that
  // content type. The client hanging up cancels exactly this call through the
  // handle the MCP engine hands back below (kills the child process tree) — never
  // an id lookup that could kill a different call sharing the id.
  if (requestId !== undefined && method === "tools/call" && wantsSse) {
    // The stream body runs after this handler returns (outside the request's
    // AsyncLocalStorage scope), so capture the identity and re-establish it there
    // — otherwise the run this tools/call creates would be owned and audited as
    // the anonymous principal instead of the authenticated caller.
    const captured = ctx.current();
    return {
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
      body: "",
      stream: (target) => {
        // Capture this call's own cancel handle (set synchronously as the call
        // registers) and fire it on disconnect — no id lookup.
        const control: { cancel?: () => void } = {};
        target.onAbort(() => control.cancel?.());
        const streamScope: McpHttpScope = { ...scope, registerCanceller: (fn) => void (control.cancel = fn) };
        return ctx.reqCtx.run(captured, () =>
          ctx.mcp.handleLine(
            trimmed,
            (m) => {
              if (!target.aborted) target.write(`data: ${JSON.stringify(m)}\n\n`);
            },
            streamScope,
          ),
        );
      },
    };
  }

  // JSON mode: buffer this message's outbound traffic and return the reply.
  const collected: Record<string, unknown>[] = [];
  await ctx.mcp.handleLine(trimmed, (m) => collected.push(m), scope);
  // A pure notification produces nothing to return.
  if (collected.length === 0) return { status: 202, headers: {}, body: "" };
  const reply = collected.find((m) => "id" in m) ?? collected[collected.length - 1];
  return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(reply) };
}
