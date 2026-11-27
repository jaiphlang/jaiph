import type { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "../shared/mcp-server";
import type { RunRegistry } from "./run-registry";
import type { Authenticator, Capability, Principal } from "./auth";
import type { ServeHandlerOptions, ServeRequest, ServeResponse } from "./types";

/** 1 MiB cap on request bodies (design doc). */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The authenticated principal + correlation id of the request in flight. Carried
 * through an `AsyncLocalStorage` so capability checks, run ownership, audit
 * logging, and telemetry identity all read one consistent identity without
 * threading it through every handler.
 */
export interface ReqIdentity {
  principal: Principal;
  correlationId: string;
}

/**
 * The shared, request-independent wiring every route handler reads: the handler
 * options, the run registry, the MCP protocol engine, the auth engine, and the
 * per-request identity store. A plain object (no methods beyond `current`), built
 * once in the {@link ServeHandler} constructor and passed to each handler.
 */
export interface ServeContext {
  opts: ServeHandlerOptions;
  registry: RunRegistry;
  mcp: McpServer;
  auth: Authenticator;
  /** Whether `/docs` and `/openapi.json` are exposed. */
  exposeDocs: boolean;
  /** Per-request identity store; the dispatcher populates it after authenticating. */
  reqCtx: AsyncLocalStorage<ReqIdentity>;
  /** Identity of the request in flight; open-mode default outside a request. */
  current: () => ReqIdentity;
}

/**
 * What authorization a route requires:
 * - a concrete {@link Capability} — authenticate, then require that capability;
 * - `"open"` — no auth (must be a documented public path);
 * - `"mcp"` — authenticate, but defer the per-JSON-RPC-method capability check to
 *   the MCP handler (which returns JSON-RPC errors, not HTTP status codes);
 * - `"authed"` — authenticate with no specific capability (the REST-prefix 404
 *   fallbacks: an unmatched `/defs/*` or `/runs/*` path still gates on a token,
 *   as the pre-table `isRestApi` router did, then answers 404).
 */
export type RouteCapability = Capability | "open" | "mcp" | "authed";

/**
 * One entry in the route table. The dispatcher matches `pattern` against the
 * request path (capture groups become `params`) and `method` against the verb,
 * applies auth + the capability check in one place, then calls `handle`.
 */
export interface Route {
  method: string;
  pattern: RegExp;
  capability: RouteCapability;
  /**
   * When `false`, a path match with the wrong method falls through to the next
   * route (and ultimately a 404) instead of a 405 — used by the `/` redirect and
   * the single-segment invoke catch-all, which must not shadow a bare GET as 405.
   * Defaults to `true` (a wrong method on a known path is 405).
   */
  strictMethod?: boolean;
  handle: (ctx: ServeContext, req: ServeRequest, params: string[]) => ServeResponse | Promise<ServeResponse>;
}

/** A `RegExp` matching exactly `path` (regex metacharacters escaped). */
export function exactPath(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
}

/** A JSON response with the standard content type. */
export function jsonResponse(status: number, obj: unknown): ServeResponse {
  return { status, headers: { "content-type": "application/json" }, body: JSON.stringify(obj) };
}

/** An `{ error: { code, message } }` JSON response. */
export function errorResponse(status: number, code: string, message: string): ServeResponse {
  return { status, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: { code, message } }) };
}

/** 405 for a known path reached with the wrong method. */
export function methodNotAllowed(): ServeResponse {
  return errorResponse(405, "E_METHOD_NOT_ALLOWED", "method not allowed");
}

/** 403 for a principal missing a required capability. */
export function forbidden(cap: Capability): ServeResponse {
  return errorResponse(403, "E_FORBIDDEN", `the principal lacks the "${cap}" capability`);
}

/** 415 for a run-initiating POST (`/mcp`, `POST /{name}`) without a JSON body type. */
export function unsupportedMediaType(): ServeResponse {
  return errorResponse(415, "E_UNSUPPORTED_MEDIA_TYPE", "request body must be application/json");
}
