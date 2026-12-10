import { buildOpenApi } from "./openapi";
import {
  DOCS_HTML,
  SWAGGER_UI_BUNDLE_JS,
  SWAGGER_UI_CSS,
  SWAGGER_UI_BUNDLE_PATH,
  SWAGGER_UI_CSS_PATH,
} from "./docs";
import { errorResponse, exactPath, jsonResponse, type Route, type ServeContext } from "./serve-context";
import type { ServeResponse } from "./types";

/**
 * The credential-free surface: the `/` redirect, `/healthz`, and — gated by
 * `exposeDocs` — `/openapi.json`, `/docs`, and the self-hosted Swagger UI assets.
 * Every route here is `capability: "open"` (no auth); the dispatcher returns 405
 * for a wrong method on any of them except the non-strict `/` redirect.
 */
export const openRoutes: Route[] = [
  {
    method: "GET",
    pattern: /^\/$/,
    capability: "open",
    // A wrong method on `/` is a 404 (not 405): it is only a GET redirect.
    strictMethod: false,
    handle: () => ({ status: 302, headers: { location: "/docs" }, body: "" }),
  },
  {
    method: "GET",
    pattern: /^\/healthz$/,
    capability: "open",
    handle: (ctx) =>
      jsonResponse(200, {
        status: "ok",
        version: ctx.opts.version,
        tools: ctx.opts.getTools().length,
        in_flight: ctx.registry.inFlight(),
      }),
  },
  {
    method: "GET",
    pattern: /^\/openapi\.json$/,
    capability: "open",
    handle: (ctx) => {
      if (!ctx.exposeDocs) return withDocsHeaders(errorResponse(404, "E_NOT_FOUND", "not found: /openapi.json"));
      return withDocsHeaders(
        jsonResponse(200, buildOpenApi(ctx.opts.getTools(), { title: ctx.opts.serverTitle, version: ctx.opts.version })),
      );
    },
  },
  {
    method: "GET",
    pattern: /^\/docs$/,
    capability: "open",
    handle: (ctx) => {
      if (!ctx.exposeDocs) return withDocsHeaders(errorResponse(404, "E_NOT_FOUND", "not found: /docs"));
      return withDocsHeaders({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: DOCS_HTML });
    },
  },
  {
    method: "GET",
    pattern: exactPath(SWAGGER_UI_BUNDLE_PATH),
    capability: "open",
    handle: (ctx) => withDocsHeaders(serveAsset(ctx, true)),
  },
  {
    method: "GET",
    pattern: exactPath(SWAGGER_UI_CSS_PATH),
    capability: "open",
    handle: (ctx) => withDocsHeaders(serveAsset(ctx, false)),
  },
];

/**
 * Anti-framing + no-sniff headers for every `/docs`, Swagger UI asset, and
 * `/openapi.json` response. Framed by another site, Swagger UI would run on this
 * server's own origin and pass the Origin guard, so these pages refuse framing.
 */
function withDocsHeaders(res: ServeResponse): ServeResponse {
  return {
    ...res,
    headers: {
      ...res.headers,
      "content-security-policy": "frame-ancestors 'none'",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
    },
  };
}

/**
 * Self-hosted Swagger UI assets (embedded in the binary, same-origin), so `/docs`
 * needs no browser internet access. Gated by `exposeDocs` like `/docs`.
 */
function serveAsset(ctx: ServeContext, isJs: boolean): ServeResponse {
  if (!ctx.exposeDocs) {
    return errorResponse(404, "E_NOT_FOUND", `not found: ${isJs ? SWAGGER_UI_BUNDLE_PATH : SWAGGER_UI_CSS_PATH}`);
  }
  return {
    status: 200,
    headers: {
      "content-type": isJs ? "application/javascript; charset=utf-8" : "text/css; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
    },
    body: isJs ? SWAGGER_UI_BUNDLE_JS : SWAGGER_UI_CSS,
  };
}
