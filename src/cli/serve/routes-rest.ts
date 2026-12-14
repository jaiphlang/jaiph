import { hashArgs } from "./run-store";
import { validateToolArgs } from "../shared/tool-args";
import { isTerminal, toRunObject } from "./run-registry";
import {
  MAX_BODY_BYTES,
  errorResponse,
  jsonResponse,
  unsupportedMediaType,
  type Route,
  type ServeContext,
} from "./serve-context";
import { defaultUsageBackend, parseAgentBackend, readAgentUsage } from "../shared/agent-usage";
import { clampInt, isJsonContentType, safeDecodeSegment } from "./http-util";
import type { ServeRequest, ServeResponse } from "./types";

/** Default page size for `GET /runs` when the caller gives no `limit`. */
export const DEFAULT_RUNS_PAGE = 100;
/** Hard maximum page size for `GET /runs` — a `limit` above this is clamped. */
export const MAX_RUNS_PAGE = 1000;

/**
 * The REST run surface over the registry: list the defs, list / get / cancel
 * runs, and create (invoke) a run. Ownership filtering, the concurrency cap, and
 * idempotency all live in the registry; these handlers only shape requests and
 * responses. Capability checks (`inspect` / `cancel` / `invoke`) are applied by
 * the dispatcher from each route's declared capability.
 */
export const restRoutes: Route[] = [
  { method: "GET", pattern: /^\/defs$/, capability: "inspect", handle: handleDefs },
  { method: "GET", pattern: /^\/runs$/, capability: "inspect", handle: handleListRuns },
  { method: "POST", pattern: /^\/runs\/([^/]+)\/cancel$/, capability: "cancel", handle: handleCancelRun },
  // Shares the `/runs/{id}` pattern with the GET below, so it is non-strict: a
  // non-DELETE method falls through to the GET route instead of a 405 there.
  { method: "DELETE", pattern: /^\/runs\/([^/]+)$/, capability: "cancel", strictMethod: false, handle: handleDeleteRun },
  { method: "GET", pattern: /^\/runs\/([^/]+)$/, capability: "inspect", handle: handleGetRun },
  { method: "GET", pattern: /^\/usage$/, capability: "inspect", handle: handleUsage },
  // REST-prefix 404 fallbacks: an unmatched `/defs/*` or `/runs/*` path still
  // authenticates (as the pre-table `isRestApi` router did — probing an unknown
  // REST subpath without a token is 401, not 404), then answers 404. Any method.
  { method: "*", pattern: /^\/defs\//, capability: "authed", strictMethod: false, handle: notFound },
  { method: "*", pattern: /^\/runs\//, capability: "authed", strictMethod: false, handle: notFound },
  // The single-segment invoke catch-all MUST stay last: it shadows any bare name.
  // Non-strict so a GET to a bare name is a 404, not a 405.
  { method: "POST", pattern: /^\/([^/]+)$/, capability: "invoke", strictMethod: false, handle: handleInvoke },
];

function notFound(_ctx: ServeContext, req: ServeRequest): ServeResponse {
  return errorResponse(404, "E_NOT_FOUND", `not found: ${req.path}`);
}

/**
 * `GET /defs`: each exposed def with its parameter names and the same
 * `inputSchema` / `outputSchema` objects `tools/list` advertises, so a client
 * learns parameter shapes even when the OpenAPI document is hidden.
 */
function handleDefs(ctx: ServeContext): ServeResponse {
  const defs = ctx.opts.getTools().map((t) => ({
    name: t.name,
    description: t.description,
    params: t.params,
    input_schema: t.inputSchema,
    ...(t.outputSchema !== undefined ? { output_schema: t.outputSchema } : {}),
  }));
  return jsonResponse(200, { defs });
}

/**
 * `GET /usage`: the plan usage of the agent credential this server runs with,
 * for `?backend=` or (absent) the served module's effective backend. Same
 * reading as `jaiph usage --json`; never carries a credential value.
 */
async function handleUsage(ctx: ServeContext, req: ServeRequest): Promise<ServeResponse> {
  const raw = req.query.get("backend");
  const backend = raw === null ? undefined : parseAgentBackend(raw);
  if (backend === null) return errorResponse(400, "E_BAD_ARGS", "backend must be one of claude, cursor, codex");
  const read = ctx.opts.readUsage ?? ((b) => readAgentUsage(b ?? defaultUsageBackend(process.env), process.env));
  return jsonResponse(200, await read(backend));
}

/**
 * `GET /runs`: newest-first page of runs. `limit` defaults to
 * {@link DEFAULT_RUNS_PAGE} and is clamped to `[1, MAX_RUNS_PAGE]`; `offset`
 * defaults to 0 (clamped to `>= 0`). The response can never be unbounded — at
 * most `MAX_RUNS_PAGE` records regardless of the query. Order is stable (the
 * monotonic `order` field is unique and never reused). `total` is the full
 * visible-registry size so a client can page through it.
 */
function handleListRuns(ctx: ServeContext, req: ServeRequest): ServeResponse {
  const limit = clampInt(req.query.get("limit"), DEFAULT_RUNS_PAGE, 1, MAX_RUNS_PAGE);
  const offset = clampInt(req.query.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
  const { runs, total } = ctx.registry.list(ctx.current().principal, { limit, offset });
  return jsonResponse(200, { runs: runs.map((r) => toRunObject(r)), total, limit, offset });
}

function handleGetRun(ctx: ServeContext, _req: ServeRequest, params: string[]): ServeResponse {
  const id = safeDecodeSegment(params[0]);
  if (id === null) return errorResponse(404, "E_NOT_FOUND", "unknown run id");
  const record = ctx.registry.get(id, ctx.current().principal);
  if (!record) return errorResponse(404, "E_NOT_FOUND", "unknown run id");
  return jsonResponse(200, toRunObject(record));
}

function handleCancelRun(ctx: ServeContext, _req: ServeRequest, params: string[]): ServeResponse {
  const id = safeDecodeSegment(params[0]);
  if (id === null) return errorResponse(404, "E_NOT_FOUND", "unknown run id");
  const record = ctx.registry.get(id, ctx.current().principal);
  if (!record) return errorResponse(404, "E_NOT_FOUND", "unknown run id");
  if (isTerminal(record.status)) {
    return errorResponse(409, "E_RUN_TERMINAL", `run is already ${record.status}`);
  }
  const { principal, correlationId } = ctx.current();
  ctx.opts.log?.(
    `jaiph serve: run ${id} cancelled — principal=${principal.subject} correlation=${correlationId || "-"}`,
  );
  ctx.registry.cancel(id);
  return { status: 202, headers: { "content-type": "application/json" }, body: JSON.stringify(toRunObject(record)) };
}

/**
 * `DELETE /runs/{id}`: drop a finished run from the registry and remove its run
 * directory (artifacts and any nested runs' dirs included), freeing its
 * idempotency key. `204` on success; `409 E_RUN_ACTIVE` when the run is still
 * running (nothing removed); `404` for an unknown or unowned id. Ownership is
 * enforced exactly as for `GET`/`POST /runs/{id}/cancel`: a run the principal
 * does not own is indistinguishable from nonexistent, and the route requires the
 * `cancel` capability.
 */
function handleDeleteRun(ctx: ServeContext, _req: ServeRequest, params: string[]): ServeResponse {
  const id = safeDecodeSegment(params[0]);
  if (id === null) return errorResponse(404, "E_NOT_FOUND", "unknown run id");
  const record = ctx.registry.get(id, ctx.current().principal);
  if (!record) return errorResponse(404, "E_NOT_FOUND", "unknown run id");
  if (!isTerminal(record.status)) {
    return errorResponse(409, "E_RUN_ACTIVE", `run is still ${record.status}`);
  }
  const { principal, correlationId } = ctx.current();
  ctx.opts.log?.(
    `jaiph serve: run ${id} deleted — principal=${principal.subject} correlation=${correlationId || "-"}`,
  );
  ctx.registry.delete(id);
  return { status: 204, headers: {}, body: "" };
}

/** `POST /{name}` — invoke a def as a new run. */
async function handleInvoke(ctx: ServeContext, req: ServeRequest, params: string[]): Promise<ServeResponse> {
  const name = safeDecodeSegment(params[0]);
  if (name === null) return errorResponse(404, "E_NOT_FOUND", `not found: ${req.path}`);

  const spec = ctx.opts.getTools().find((t) => t.name === name);
  if (!spec) return errorResponse(404, "E_NOT_FOUND", `unknown def: ${name}`);

  if (req.bodyTooLarge) {
    return errorResponse(413, "E_BODY_TOO_LARGE", `request body exceeds ${MAX_BODY_BYTES} bytes`);
  }
  // A run-initiating POST must declare application/json even with no body, so a
  // cross-origin page cannot start a run with a no-preflight simple request
  // (which can only set text/plain, form, or multipart content types).
  if (!isJsonContentType(req.headers["content-type"])) {
    return unsupportedMediaType();
  }
  const hasBody = req.body.length > 0;
  let raw: Record<string, unknown>;
  if (hasBody) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body);
    } catch {
      return errorResponse(400, "E_BAD_ARGS", "request body is not valid JSON");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return errorResponse(400, "E_BAD_ARGS", "request body must be a JSON object of parameters");
    }
    raw = parsed as Record<string, unknown>;
  } else {
    raw = {};
  }

  // Param validation mirrors the MCP rules (missing / non-string / unexpected key)
  // as HTTP 400, and a typed parameter's strict-entry-check failure as 400 with the
  // `argument "<name>": …` message.
  const validated = validateToolArgs(spec, raw);
  if (!validated.ok) {
    if (validated.kind === "type") return errorResponse(400, "E_BAD_ARGS", validated.message);
    const list = validated.names.map((n) => `"${n}"`).join(", ");
    return errorResponse(
      400,
      "E_BAD_ARGS",
      validated.kind === "missing"
        ? `missing argument ${list} for "${spec.name}"`
        : `unexpected argument(s) for "${spec.name}": ${list}`,
    );
  }
  const args = validated.args;

  // Idempotency: a client that retries a create with the same key (scoped to this
  // principal + workflow) must never spawn a second expensive run.
  const idempotencyKey = req.headers["idempotency-key"];
  const principal = ctx.current().principal.subject;
  let idempotency: { key: string; argsHash: string } | undefined;
  if (typeof idempotencyKey === "string" && idempotencyKey.trim() !== "") {
    const key = `${principal}\n${spec.def}\n${idempotencyKey.trim()}`;
    const argsHash = hashArgs(args);
    const found = ctx.registry.findIdempotent(key, argsHash);
    if (found.kind === "conflict") {
      return errorResponse(
        409,
        "E_IDEMPOTENCY_CONFLICT",
        `idempotency key already used for "${spec.name}" with different arguments`,
      );
    }
    // Same key, same args → return the original run verbatim.
    if (found.kind === "replay") return jsonResponse(200, toRunObject(found.record));
    idempotency = { key, argsHash };
  }

  const identity = { subject: principal, correlationId: ctx.current().correlationId };
  const started = ctx.registry.start(spec, args, identity, undefined, idempotency);
  if ("atCapacity" in started) {
    return errorResponse(429, "E_TOO_MANY_RUNS", `too many concurrent runs (max ${ctx.opts.maxConcurrent})`);
  }
  const { record, done } = started;

  const wait = req.query.get("wait") === "true";
  if (wait) {
    await done;
    return jsonResponse(200, toRunObject(record));
  }
  return {
    status: 202,
    headers: { "content-type": "application/json", location: `/runs/${record.run_id}` },
    body: JSON.stringify(toRunObject(record)),
  };
}
