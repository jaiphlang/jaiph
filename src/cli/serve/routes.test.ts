import test from "node:test";
import assert from "node:assert/strict";
import { ROUTES } from "./routes";
import { ALL_CAPABILITIES } from "./auth";

// The one documented set of credential-free paths. A route is allowed to skip
// auth (capability "open") ONLY if its pattern matches one of these; anything
// else must declare a real capability, "mcp" (authenticate, defer the
// per-JSON-RPC-method check to the MCP handler), or "authed" (authenticate with
// no specific capability — the REST-prefix 404 fallbacks). This is the security
// invariant: no route is reachable without going through either this explicit
// open list or an auth gate.
const OPEN_PATHS = ["/", "/healthz", "/openapi.json", "/docs", "/docs/swagger-ui-bundle.js", "/docs/swagger-ui.css"];

const DECLARABLE = new Set<string>([...ALL_CAPABILITIES, "mcp", "authed"]);

test("every route declares a capability or is an explicitly documented open path", () => {
  for (const route of ROUTES) {
    if (route.capability === "open") {
      const matched = OPEN_PATHS.filter((p) => route.pattern.test(p));
      assert.equal(
        matched.length >= 1,
        true,
        `open (unauthenticated) route ${route.method} ${route.pattern} must match a documented open path`,
      );
      continue;
    }
    assert.equal(
      DECLARABLE.has(route.capability),
      true,
      `route ${route.method} ${route.pattern} must declare a capability (one of ${[...DECLARABLE].join(", ")})`,
    );
  }
});

test("every documented open path is served by exactly one open route", () => {
  for (const path of OPEN_PATHS) {
    const serving = ROUTES.filter((r) => r.pattern.test(path) && r.capability === "open");
    assert.equal(serving.length, 1, `exactly one open route must serve ${path}`);
  }
});

test("the invoke catch-all is last so it never shadows a more specific route", () => {
  const invokeIdx = ROUTES.findIndex((r) => r.pattern.source === "^\\/([^/]+)$");
  assert.notEqual(invokeIdx, -1, "the single-segment invoke route must exist");
  assert.equal(invokeIdx, ROUTES.length - 1, "the invoke catch-all must be the last route");
});
