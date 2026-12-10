import { AsyncLocalStorage } from "node:async_hooks";
import { errText } from "../../errors";
import { validateToolArgs } from "./tool-args";
import type { McpToolSpec } from "./mcp-tools";

// Re-exported so the `jaiph mcp` command maps a validated arg map to positional
// argv without a second tool-args import site (the MCP engine owns arg handling).
export { positionalToolArgs } from "./tool-args";

/**
 * Minimal MCP server over newline-delimited JSON-RPC 2.0.
 *
 * The transport and the def execution are injected so the protocol layer
 * stays a pure line-in / message-out state machine (unit-testable without
 * spawning processes). Handles: `initialize`, `ping`, `tools/list`,
 * `tools/call`; emits `notifications/tools/list_changed` on hot reload.
 * All diagnostics go through `log` (stderr) — stdout carries protocol JSON only.
 *
 * One instance drives two transports without duplicating protocol logic: the
 * `jaiph mcp` stdio loop (every outbound message goes to the constructor's
 * `write`) and `jaiph serve`'s MCP Streamable HTTP endpoint (`handleLine(line,
 * write)` routes that one message's outbound traffic — its response plus any
 * `notifications/progress` — to the request's own HTTP response). Per-call
 * routing is carried through the async call by an `AsyncLocalStorage` so
 * concurrent HTTP POSTs never cross-talk.
 */

/** MCP protocol revisions this server knows; the newest is the fallback. */
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;
/** Jaiph-specific: the principal lacks the capability a method needs (HTTP scope). */
const JSONRPC_NOT_AUTHORIZED = -32003;

export interface McpCallResult {
  /** Text returned to the client as the tool result. */
  text: string;
  /** True when the workflow failed; surfaces as `isError` on the result. */
  isError: boolean;
}

/**
 * Live hooks handed to `callTool` for one in-flight call. `onStep` fires per
 * `STEP_START`/`STEP_END` event (drives `notifications/progress`); the executor
 * registers its child-termination function via `onCancelHandle` so a
 * `notifications/cancelled` for this request id can kill the run.
 */
export interface McpCallContext {
  onStep?: (kind: string, name: string) => void;
  onCancelHandle?: (cancel: () => void) => void;
}

export interface McpServerOptions {
  serverVersion: string;
  /** Current tool list (re-read on every request so hot reload just works). */
  getTools: () => McpToolSpec[];
  /** Execute one workflow call; must never write to stdout. */
  callTool: (
    spec: McpToolSpec,
    args: Record<string, string>,
    ctx: McpCallContext,
  ) => Promise<McpCallResult>;
  /** Outbound protocol message (one JSON line on stdout). */
  write: (message: Record<string, unknown>) => void;
  /** Diagnostic line (stderr). */
  log: (message: string) => void;
}

type JsonRpcId = string | number;

/**
 * Per-request routing + cancellation scope supplied by the HTTP transport
 * (`jaiph serve`'s `POST /mcp`). Absent over stdio (`jaiph mcp`), where a single
 * trusted client drives the server and cancellation is keyed by the bare
 * JSON-RPC id. When present it makes each `tools/call` independent (tracked under
 * a server-generated key, so two calls sharing a client-chosen id never clobber
 * each other), scopes a `notifications/cancelled` to the sending principal and
 * the `cancel` capability, and hands the handler the created call's exact cancel
 * handle for an SSE disconnect (never an id lookup).
 */
export interface McpHttpScope {
  /** Principal that owns a `tools/call` created in this scope (cancel ownership). */
  owner: string;
  /** Whether this request's principal may cancel (the `cancel` capability). */
  canCancel: boolean;
  /**
   * Whether this request's principal may list tools (the `inspect` capability).
   * Defense in depth: `tools/list` is refused with `-32003` when false, mirroring
   * the `invoke` re-check in `callTool`. Always set by the HTTP transport; stdio
   * passes no scope, so this never gates a trusted local client.
   */
  canInspect: boolean;
  /**
   * Called synchronously, as a `tools/call` is registered, with that call's
   * exact cancel handle — so an SSE disconnect cancels precisely this call.
   */
  registerCanceller?: (cancel: () => void) => void;
}

/** Bookkeeping for one in-flight `tools/call` so it can be cancelled. */
interface InFlightCall {
  /** Set once the client requests cancellation for this request id. */
  cancelled: boolean;
  /** Terminates the running child; populated once the executor spawns it. */
  cancelRun?: () => void;
  /** Client-chosen JSON-RPC id, matched by `notifications/cancelled`. */
  requestId: JsonRpcId;
  /** Principal that created this call over HTTP; `undefined` over stdio. */
  owner?: string;
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "string" || typeof value === "number";
}

/**
 * Parse a record-returning def's canonical-JSON result into `structuredContent`.
 * The result text is already the canonical record (its `return_value.txt`), so
 * this just re-parses it; a non-object or unparseable text (e.g. truncated at a
 * byte cap) yields `undefined` so the call still returns its text block.
 */
function parseStructuredContent(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return undefined;
}

/** Read `params._meta.progressToken` (string or number) if present. */
function readProgressToken(params: Record<string, unknown>): JsonRpcId | undefined {
  const meta = params._meta;
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return undefined;
  const token = (meta as Record<string, unknown>).progressToken;
  return isJsonRpcId(token) ? token : undefined;
}

/** Outbound protocol message writer (one JSON message). */
type WriteFn = (message: Record<string, unknown>) => void;

export class McpServer {
  private readonly opts: McpServerOptions;
  private initialized = false;
  /**
   * In-flight `tools/call` requests, for progress routing + cancellation. Keyed
   * by the bare JSON-RPC id over stdio (one trusted client), or by a
   * server-generated key over HTTP so two calls sharing a client id stay
   * independent. Each entry records its `requestId` + owning principal so a
   * scoped `notifications/cancelled` finds the right call.
   */
  private readonly inFlight = new Map<JsonRpcId, InFlightCall>();
  /** Monotonic source for the per-HTTP-call in-flight key (collision-free). */
  private callSeq = 0;
  /**
   * Per-`handleLine` outbound writer, set when the transport routes one
   * message's replies to a dedicated sink (the HTTP endpoint). Propagates
   * across the `tools/call` await so its `notifications/progress` and final
   * response land on the same sink; absent (stdio) the constructor `write` is
   * used.
   */
  private readonly writeStore = new AsyncLocalStorage<WriteFn>();

  constructor(opts: McpServerOptions) {
    this.opts = opts;
  }

  /** Route one outbound message to the active per-call sink, else the transport default. */
  private write(message: Record<string, unknown>): void {
    (this.writeStore.getStore() ?? this.opts.write)(message);
  }

  /**
   * Kill every in-flight call's run (second-signal shutdown: child + container
   * teardown through each call's cancel handle). Unlike a client
   * `notifications/cancelled`, the calls are NOT marked cancelled: each killed
   * run settles with a normal `isError` response, so a shutdown drain awaiting
   * those calls completes deterministically.
   */
  cancelAll(): void {
    for (const entry of this.inFlight.values()) entry.cancelRun?.();
  }

  /** Tell connected clients the tool list changed (hot reload). */
  notifyToolsChanged(): void {
    if (!this.initialized) return;
    this.opts.write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  }

  /**
   * Handle one inbound line. Async because `tools/call` runs a workflow. When
   * `write` is supplied (the HTTP transport), every message this line produces —
   * response and progress notifications — is routed to it instead of the
   * transport default, for the whole async lifetime of the call.
   */
  handleLine(line: string, write?: WriteFn, scope?: McpHttpScope): Promise<void> {
    if (write) return this.writeStore.run(write, () => this.dispatch(line, scope));
    return this.dispatch(line, scope);
  }

  private async dispatch(line: string, scope?: McpHttpScope): Promise<void> {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        this.writeError(null, JSONRPC_INVALID_REQUEST, "request must be a JSON object");
        return;
      }
      message = parsed as Record<string, unknown>;
    } catch {
      this.writeError(null, JSONRPC_PARSE_ERROR, "parse error: invalid JSON");
      return;
    }

    const method = typeof message.method === "string" ? message.method : undefined;
    const hasId = typeof message.id === "string" || typeof message.id === "number";
    const id = hasId ? (message.id as JsonRpcId) : undefined;

    const params =
      typeof message.params === "object" && message.params !== null && !Array.isArray(message.params)
        ? (message.params as Record<string, unknown>)
        : {};

    // Responses from the client (to server-initiated requests) and unknown
    // notifications are ignored; only requests need an answer.
    if (method === undefined) return;
    if (!hasId) {
      // Notification. `notifications/cancelled` aborts an in-flight call;
      // everything else (`notifications/initialized`, …) is a no-op.
      if (method === "notifications/cancelled") this.handleCancelled(params, scope);
      return;
    }

    switch (method) {
      case "initialize":
        this.handleInitialize(id!, params);
        return;
      case "ping":
        this.writeResult(id!, {});
        return;
      case "tools/list":
        // Defense in depth: when the HTTP transport says this principal lacks
        // `inspect`, refuse here too — so a body that slips past the route's
        // capability gate can never reach the tool list. Stdio passes no scope.
        if (scope && !scope.canInspect) {
          this.writeError(id!, JSONRPC_NOT_AUTHORIZED, `not authorized: the principal lacks the "inspect" capability`);
          return;
        }
        this.handleToolsList(id!);
        return;
      case "tools/call":
        await this.handleToolsCall(id!, params, scope);
        return;
      default:
        this.writeError(id!, JSONRPC_METHOD_NOT_FOUND, `method not found: ${method}`);
    }
  }

  private handleInitialize(id: JsonRpcId, params: Record<string, unknown>): void {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : LATEST_PROTOCOL_VERSION;
    this.initialized = true;
    this.writeResult(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "jaiph", title: "Jaiph", version: this.opts.serverVersion },
    });
  }

  private handleToolsList(id: JsonRpcId): void {
    const tools = this.opts.getTools().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      // Only a def with a definite record return advertises an outputSchema.
      ...(t.outputSchema !== undefined ? { outputSchema: t.outputSchema } : {}),
    }));
    this.writeResult(id, { tools });
  }

  private async handleToolsCall(id: JsonRpcId, params: Record<string, unknown>, scope?: McpHttpScope): Promise<void> {
    const name = typeof params.name === "string" ? params.name : "";
    const spec = this.opts.getTools().find((t) => t.name === name);
    if (!spec) {
      this.writeError(id, JSONRPC_INVALID_PARAMS, `unknown tool: ${name || "(missing name)"}`);
      return;
    }

    const rawArgs =
      typeof params.arguments === "object" && params.arguments !== null && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    const validated = validateToolArgs(spec, rawArgs);
    if (!validated.ok) {
      // A type error is a tool error result (isError), not a protocol error:
      // the arguments were well-formed JSON-RPC, one just failed the type check.
      if (validated.kind === "type") {
        this.writeResult(id, { content: [{ type: "text", text: validated.message }], isError: true });
        return;
      }
      const list = validated.names.map((n) => `"${n}"`).join(", ");
      this.writeError(
        id,
        JSONRPC_INVALID_PARAMS,
        validated.kind === "missing"
          ? `missing argument ${list} for tool "${spec.name}"`
          : `unknown argument(s) for tool "${spec.name}": ${list}`,
      );
      return;
    }
    const args = validated.args;

    // Track this call for progress routing + cancellation. Over HTTP (scope
    // present) the key is a server-generated one so two calls sharing the
    // client id `id` are independent; the bare `id` is kept on the entry for a
    // `notifications/cancelled` to match, alongside the owning principal. Over
    // stdio (no scope) the key stays the bare id — one trusted client.
    const key: JsonRpcId = scope ? `http:${this.callSeq++}` : id;
    const entry: InFlightCall = { cancelled: false, requestId: id, owner: scope?.owner };
    this.inFlight.set(key, entry);
    // Hand the HTTP transport this call's exact cancel handle so an SSE
    // disconnect cancels precisely this call, never one that shares the id.
    scope?.registerCanceller?.(() => {
      entry.cancelled = true;
      entry.cancelRun?.();
    });
    const ctx = this.buildCallContext(key, entry, readProgressToken(params));
    try {
      const result = await this.opts.callTool(spec, args, ctx);
      // A cancelled call must not produce a response (spec requirement).
      if (entry.cancelled) return;
      // A def with a definite record return (`outputSchema` present) carries the
      // canonical record as `structuredContent`, alongside a text block with the
      // same canonical JSON. Other returns stay text-only.
      const structured =
        !result.isError && spec.outputSchema !== undefined ? parseStructuredContent(result.text) : undefined;
      this.writeResult(id, {
        content: [{ type: "text", text: result.text }],
        isError: result.isError,
        ...(structured !== undefined ? { structuredContent: structured } : {}),
      });
    } catch (err) {
      if (entry.cancelled) return;
      const message = errText(err);
      this.opts.log(`jaiph mcp: tool "${spec.name}" crashed: ${message}`);
      this.writeError(id, JSONRPC_INTERNAL_ERROR, `tool "${spec.name}" failed: ${message}`);
    } finally {
      // Drop the entry only after the response is sent: `onStep` gates progress
      // notifications on `inFlight.has(key)`, so this also stops late progress.
      this.inFlight.delete(key);
    }
  }

  /**
   * Wire the executor hooks for one call: translate step events into monotonic
   * `notifications/progress` (only when the client sent a progressToken) and
   * capture the child-termination function for cancellation.
   */
  private buildCallContext(
    key: JsonRpcId,
    entry: InFlightCall,
    progressToken: JsonRpcId | undefined,
  ): McpCallContext {
    let progress = 0;
    return {
      onStep:
        progressToken === undefined
          ? undefined
          : (kind, name): void => {
              // Suppress once the call is cancelled or its response was sent.
              if (entry.cancelled || !this.inFlight.has(key)) return;
              progress += 1;
              this.write({
                jsonrpc: "2.0",
                method: "notifications/progress",
                params: { progressToken, progress, message: `${kind} ${name}`.trim() },
              });
            },
      onCancelHandle: (cancel): void => {
        entry.cancelRun = cancel;
        // Cancellation may arrive before the child is spawned; honor it now.
        if (entry.cancelled) cancel();
      },
    };
  }

  /**
   * Terminate the child of an in-flight call named by `notifications/cancelled`.
   * Over stdio (no scope) it matches the bare request id — one trusted client.
   * Over HTTP (scope present) it cancels only a call the SAME principal created,
   * and only when that principal holds the `cancel` capability; otherwise it is
   * a no-op (the transport still answers 202). Keyed by a server-generated id
   * over HTTP, so the match is by the entry's recorded `requestId`.
   */
  private handleCancelled(params: Record<string, unknown>, scope?: McpHttpScope): void {
    const requestId = params.requestId;
    if (!isJsonRpcId(requestId)) return;
    if (scope && !scope.canCancel) return;
    for (const entry of this.inFlight.values()) {
      if (entry.requestId !== requestId) continue;
      if (scope && entry.owner !== scope.owner) continue;
      entry.cancelled = true;
      entry.cancelRun?.();
    }
  }

  private writeResult(id: JsonRpcId, result: Record<string, unknown>): void {
    this.write({ jsonrpc: "2.0", id, result });
  }

  private writeError(id: JsonRpcId | null, code: number, message: string): void {
    this.write({ jsonrpc: "2.0", id, error: { code, message } });
  }
}
