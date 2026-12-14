import { randomUUID } from "node:crypto";
import { openRoutes } from "./routes-open";
import { mcpRoutes } from "./routes-mcp";
import { runFileRoutes } from "./routes-runfiles";
import { restRoutes } from "./routes-rest";
import { errorResponse, forbidden, methodNotAllowed, type Route, type ReqIdentity, type ServeContext } from "./serve-context";
import { safeCorrelationId } from "./http-util";
import type { Principal } from "./auth";
import type { ServeRequest, ServeResponse } from "./types";

/**
 * The full route table, in precedence order. The credential-free open routes come
 * first, then `/mcp`, the run-file endpoints, and the REST run surface. The
 * single-segment invoke catch-all (`POST /{name}`) is last so it never shadows a
 * more specific path. The first route whose `pattern` matches a request path
 * decides how that request is handled (see {@link dispatch}).
 */
export const ROUTES: Route[] = [...openRoutes, ...mcpRoutes, ...runFileRoutes, ...restRoutes];

/**
 * Match a request against {@link ROUTES} and apply the one authorization pass:
 * open routes run with no auth; every other route authenticates once, then (for a
 * concrete capability) checks it before dispatching. The `"mcp"` capability
 * authenticates but defers the per-method check to the MCP handler. Method
 * mismatches on a strict route are 405 (after auth, for a non-open route, matching
 * the pre-refactor order where auth precedes the method check); a mismatch on a
 * non-strict route (the `/` redirect, the invoke catch-all) falls through to 404.
 */
export async function dispatch(ctx: ServeContext, req: ServeRequest): Promise<ServeResponse> {
  const { method, path } = req;
  for (const route of ROUTES) {
    const m = route.pattern.exec(path);
    if (!m) continue;
    const params = m.slice(1);
    const methodOk = route.method === "*" || route.method === method;

    if (route.capability === "open") {
      if (methodOk) return route.handle(ctx, req, params);
      if (route.strictMethod === false) continue;
      return methodNotAllowed();
    }

    // Non-open route: authenticate first (so a missing/invalid token is 401 even
    // on a method mismatch), then enforce the method and capability. Only the
    // handler call needs the request-identity scope; the 405/403 shapes do not.
    if (!methodOk && route.strictMethod === false) continue;
    const tokenHeader = ctx.auth.tokenHeader;
    const auth = await ctx.auth.authenticate(
      req.headers["authorization"],
      tokenHeader ? req.headers[tokenHeader] : undefined,
    );
    if (!auth.ok) return errorResponse(auth.status, auth.code, auth.message);
    if (!methodOk) return methodNotAllowed();
    // "mcp" and "authed" require auth but no single capability (the MCP handler
    // checks per method; the REST-prefix fallbacks only 404). Any other value is a
    // concrete capability the principal must hold.
    if (route.capability !== "mcp" && route.capability !== "authed" && !auth.principal.capabilities.has(route.capability)) {
      return forbidden(route.capability);
    }
    return ctx.reqCtx.run(identityFor(auth.principal, req), () => route.handle(ctx, req, params));
  }
  return errorResponse(404, "E_NOT_FOUND", `not found: ${path}`);
}

/** The request identity to run under: the authenticated principal + correlation id. */
function identityFor(principal: Principal, req: ServeRequest): ReqIdentity {
  return { principal, correlationId: correlationOf(req) };
}

/**
 * The request/correlation id for this request: an `X-Correlation-Id` /
 * `X-Request-Id` header if the caller supplied an audit-safe one (restricted to
 * `[A-Za-z0-9._:-]`, ≤128 chars), else a fresh UUID. The charset admits no
 * whitespace, `=`, or newline, so a caller-chosen value can never forge a
 * `key=value` pair (or a second line) in an audit log line.
 */
function correlationOf(req: ServeRequest): string {
  const raw = req.headers["x-correlation-id"] ?? req.headers["x-request-id"];
  return safeCorrelationId(raw) ?? randomUUID();
}
