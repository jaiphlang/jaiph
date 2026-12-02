import { AsyncLocalStorage } from "node:async_hooks";
import type { McpToolSpec } from "../shared/mcp-tools";
import { McpServer, type McpCallContext } from "../shared/mcp-server";
import { RunRegistry } from "./run-registry";
import { dispatch } from "./routes";
import { createAuthenticator, openPrincipal, type Authenticator } from "./auth";
import { checkRequestOrigin, type OriginGuardConfig } from "./origin";
import { errorResponse, type ReqIdentity, type ServeContext } from "./serve-context";
import type { RunRecord, ServeRequest, ServeResponse, ServeHandlerOptions } from "./types";

export { MAX_BODY_BYTES } from "./serve-context";
export type { RunStatus, RunRecord, ServeRequest, ServeResponse, ServeHandlerOptions } from "./types";

/**
 * HTTP request router for `jaiph serve`. A pure request-in / response-out state
 * machine over an injected execution layer + {@link RunRegistry}, so the whole
 * surface — auth, arg validation, error shapes, wait semantics, cancel, the
 * concurrency cap, and generated OpenAPI — is unit testable without opening a
 * socket. The `node:http` glue (`server.ts`) only reads the body and streams this
 * response back.
 *
 * Routing is a table ({@link dispatch} over `ROUTES`): each route declares its
 * method, path pattern, and required capability, and auth + the capability check
 * are applied in one place. The run state lives entirely in the registry; the MCP
 * engine funnels its `tools/call` into the same registry as the REST endpoint, so
 * both transports share one concurrency cap and one set of cancellation rules.
 */
export class ServeHandler {
  private readonly ctx: ServeContext;
  private readonly registry: RunRegistry;
  private readonly auth: Authenticator;
  private readonly maxConcurrent: number;
  /**
   * The authenticated principal + correlation id of the request in flight,
   * propagated across every async step (including the MCP engine's `tools/call`
   * dispatch). Absent only outside a request (defaults to open).
   */
  private readonly reqCtx = new AsyncLocalStorage<ReqIdentity>();
  /** Bound address + allowlists for the cross-origin / Host guard. */
  private readonly boundHost: string;
  private readonly getBoundPort: () => number;
  private readonly allowedOrigins: Set<string>;
  private readonly allowedHosts: Set<string> | undefined;

  constructor(opts: ServeHandlerOptions) {
    this.maxConcurrent = opts.maxConcurrent;
    this.auth = opts.authenticator ?? createAuthenticator({ token: opts.token });
    this.boundHost = opts.boundHost ?? "127.0.0.1";
    this.getBoundPort = opts.getBoundPort ?? (() => 0);
    this.allowedOrigins = new Set(opts.allowedOrigins ?? []);
    this.allowedHosts = opts.allowedHosts ? new Set(opts.allowedHosts) : undefined;
    this.registry = new RunRegistry({
      maxConcurrent: opts.maxConcurrent,
      now: opts.now,
      callTool: opts.callTool,
      newRunId: opts.newRunId,
      persistRun: opts.persistRun,
      retainRuns: opts.retainRuns,
      retainAgeSec: opts.retainAgeSec,
      resolveRunDir: opts.resolveRunDir,
      removeRunDir: opts.removeRunDir,
      initialRuns: opts.initialRuns,
    });
    // MCP protocol engine for `POST /mcp` (Streamable HTTP). Reuses the exact
    // stdio state machine (`jaiph mcp`); its `tools/call` funnels into the same
    // registry the REST endpoint uses. Per-request outbound routing is handled by
    // `handleLine(line, write)` from the MCP route.
    const mcp = new McpServer({
      serverVersion: opts.version,
      getTools: opts.getTools,
      callTool: (spec, args, c) => this.callToolAsRun(spec, args, c),
      // Server-initiated broadcasts have no HTTP sink without a GET stream (not
      // offered); every real reply is routed per-request via handleLine(write).
      write: () => {},
      log: opts.log ?? ((): void => {}),
    });
    this.ctx = {
      opts,
      registry: this.registry,
      mcp,
      auth: this.auth,
      exposeDocs: opts.exposeDocs ?? true,
      reqCtx: this.reqCtx,
      current: () => this.reqCtx.getStore() ?? { principal: openPrincipal(), correlationId: "" },
    };
  }

  /**
   * Bridge an MCP `tools/call` into the shared run path. Registers a run
   * (respecting the concurrency cap), forwards MCP progress/cancel hooks, waits
   * for it to finish, then reports the finalized record as an MCP result. At
   * capacity the call comes back as a normal `isError` result — the MCP analogue
   * of the REST `429`, not a protocol error.
   */
  private async callToolAsRun(
    spec: McpToolSpec,
    args: Record<string, string>,
    c: McpCallContext,
  ): Promise<{ text: string; isError: boolean }> {
    const { principal, correlationId } = this.ctx.current();
    if (!principal.capabilities.has("invoke")) {
      return { text: `not authorized: the principal lacks the "invoke" capability`, isError: true };
    }
    const started = this.registry.start(
      spec,
      args,
      { subject: principal.subject, correlationId },
      { onStep: c.onStep, onCancelHandle: c.onCancelHandle },
    );
    if ("atCapacity" in started) {
      return { text: `too many concurrent runs (max ${this.maxConcurrent})`, isError: true };
    }
    await started.done;
    const r = started.record;
    return { text: r.result_text ?? "", isError: r.status !== "succeeded" };
  }

  async handleRequest(req: ServeRequest): Promise<ServeResponse> {
    // Reject a cross-origin `Origin` or a wrong `Host` before any routing, so a
    // web page on another origin (or a DNS-rebinding name) can neither start a
    // run nor read `/runs`, events, or artifacts. A same-origin request (the
    // Swagger UI) and a request with no `Origin` (curl, MCP clients) pass.
    const rejection = checkRequestOrigin(req.headers, this.originConfig());
    if (rejection) return errorResponse(403, rejection.code, rejection.message);
    return dispatch(this.ctx, req);
  }

  /** In-memory run registry, keyed by run id. Exposed so tests can inspect it. */
  get runs(): ReadonlyMap<string, RunRecord> {
    return this.registry.runs;
  }

  /** Number of runs still executing (drives the concurrency cap + healthz). */
  inFlight(): number {
    return this.registry.inFlight();
  }

  /** Cancel every still-running run (second-signal shutdown: child + container teardown). */
  cancelAll(): void {
    this.registry.cancelAll();
  }

  /** Current cross-origin / Host guard config (bound port is read per request). */
  private originConfig(): OriginGuardConfig {
    return {
      boundHost: this.boundHost,
      boundPort: this.getBoundPort(),
      allowedOrigins: this.allowedOrigins,
      allowedHosts: this.allowedHosts,
    };
  }
}
