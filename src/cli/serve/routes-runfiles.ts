import { closeSync, statSync } from "node:fs";
import { join } from "node:path";
import { verifyRunJournal } from "../../runtime";
import { listArtifacts, openArtifact, streamRunEventsSse, RUN_SUMMARY } from "./runfiles";
import { isTerminal } from "./run-registry";
import { errorResponse, jsonResponse, type Route, type ServeContext } from "./serve-context";
import { contentDisposition, safeDecodeSegment } from "./http-util";
import type { RunRecord, ServeRequest, ServeResponse } from "./types";

/**
 * The run-file endpoints over the registry: the run's event journal (NDJSON or
 * SSE follow) and its published artifacts (list + download). Each resolves the
 * run's host-side directory through the registry (which caches the scan per
 * record) and serves files straight from disk with backpressure — nothing is
 * buffered whole. All three require the `inspect` capability (from the route).
 */
export const runFileRoutes: Route[] = [
  { method: "GET", pattern: /^\/runs\/([^/]+)\/events$/, capability: "inspect", handle: handleRunEvents },
  { method: "GET", pattern: /^\/runs\/([^/]+)\/artifacts$/, capability: "inspect", handle: handleListArtifacts },
  { method: "GET", pattern: /^\/runs\/([^/]+)\/artifacts\/(.+)$/, capability: "inspect", handle: handleDownloadArtifact },
];

/** Resolve a run id (decoded, owned) to a record, or an `E_NOT_FOUND` response. */
function lookup(ctx: ServeContext, raw: string): { record: RunRecord } | { error: ServeResponse } {
  const id = safeDecodeSegment(raw);
  if (id === null) return { error: errorResponse(404, "E_NOT_FOUND", "unknown run id") };
  const record = ctx.registry.get(id, ctx.current().principal);
  if (!record) return { error: errorResponse(404, "E_NOT_FOUND", "unknown run id") };
  return { record };
}

/**
 * Hard-fail a tampered keyed journal (finding H-3): a `409 E_TAMPERED` response
 * when the run's keyed chain does not verify, else `null`. Shared by the ndjson
 * snapshot and the already-terminal SSE path so both reject identically before a
 * byte is served.
 */
function tamperedResponse(dir: string | null): ServeResponse | null {
  if (!dir) return null;
  const integrity = verifyRunJournal(dir);
  if (integrity.verified && !integrity.ok) {
    return errorResponse(409, "E_TAMPERED", `run journal failed integrity verification: ${integrity.error}`);
  }
  return null;
}

/**
 * `GET /runs/{id}/events`. Default: the run's `run_summary.jsonl` as
 * `application/x-ndjson`, streamed verbatim (never buffered whole), then close.
 * `Accept: text/event-stream`: SSE replay + live follow until the run is terminal.
 * Both modes verify the keyed journal: the snapshot and an already-terminal SSE
 * request hard-fail with `409 E_TAMPERED`; an SSE follow that turns terminal
 * later closes with `event: error` (`E_TAMPERED`) instead of `event: end`. The
 * journal's own redaction is the redaction guarantee; raw capture files are
 * never served.
 */
function handleRunEvents(ctx: ServeContext, req: ServeRequest, params: string[]): ServeResponse {
  const found = lookup(ctx, params[0]);
  if ("error" in found) return found.error;
  const record = found.record;
  const wantsSse = (req.headers["accept"] ?? "").includes("text/event-stream");
  const resolveRunDir = (): string | null => ctx.registry.runDir(record);
  if (!wantsSse) {
    const dir = resolveRunDir();
    // Never serve the raw ndjson snapshot of a run whose keyed chain does not
    // verify.
    const tampered = tamperedResponse(dir);
    if (tampered) return tampered;
    const file = dir ? join(dir, RUN_SUMMARY) : null;
    let size = 0;
    if (file) {
      try {
        size = statSync(file).size;
      } catch {
        size = 0; // Absent journal serves as an empty body.
      }
    }
    return {
      status: 200,
      headers: { "content-type": "application/x-ndjson", "content-length": String(size) },
      body: "",
      bodyFile: file && size > 0 ? { path: file, size } : undefined,
    };
  }
  // An already-terminal run can be verified now (the key is persisted once
  // terminal): reject a tampered journal with the same 409 the snapshot returns,
  // before switching the response to a stream.
  if (isTerminal(record.status)) {
    const tampered = tamperedResponse(resolveRunDir());
    if (tampered) return tampered;
  }
  return {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
    body: "",
    stream: (target) =>
      streamRunEventsSse(target, {
        resolveRunDir,
        isTerminal: () => isTerminal(record.status),
        // Verified once the run is terminal; a live follow that only turns
        // terminal later closes with `event: error` on a tamper verdict rather
        // than the 409 above (the status line is long gone by then).
        verify: () => {
          const dir = resolveRunDir();
          return dir ? verifyRunJournal(dir) : { verified: false, ok: true };
        },
        pollMs: ctx.opts.ssePollMs ?? 250,
        keepAliveMs: ctx.opts.sseKeepAliveMs ?? 15000,
      }),
  };
}

/** `GET /runs/{id}/artifacts`: JSON list of published files (empty when none). */
function handleListArtifacts(ctx: ServeContext, _req: ServeRequest, params: string[]): ServeResponse {
  const found = lookup(ctx, params[0]);
  if ("error" in found) return found.error;
  const dir = ctx.registry.runDir(found.record);
  return jsonResponse(200, { artifacts: dir ? listArtifacts(dir) : [] });
}

/**
 * `GET /runs/{id}/artifacts/{path}`: download one published file as
 * `application/octet-stream`, streamed with backpressure — the complete artifact
 * is never buffered, so an arbitrarily large file costs no server memory.
 * `maxArtifactBytes > 0` refuses larger files with 413. Traversal-proof — anything
 * escaping the run's `artifacts/` dir (`..`, absolute paths, escaping symlinks) is
 * a 404, and raw `%06d-*.out`/`.err` capture files (run-dir root, not
 * `artifacts/`) are unreachable by construction.
 */
function handleDownloadArtifact(ctx: ServeContext, _req: ServeRequest, params: string[]): ServeResponse {
  const found = lookup(ctx, params[0]);
  if ("error" in found) return found.error;
  const dir = ctx.registry.runDir(found.record);
  if (!dir) return errorResponse(404, "E_NOT_FOUND", "unknown artifact");
  const requested = safeDecodeSegment(params[1]);
  if (requested === null) return errorResponse(404, "E_NOT_FOUND", "unknown artifact");
  // Resolve and open in one step: the file is opened once (O_NOFOLLOW) and its
  // size + type come from fstat on that descriptor, so a step cannot swap the final
  // component for an escaping symlink between the check and the read. The HTTP
  // layer streams from this fd and closes it when done.
  const opened = openArtifact(dir, requested);
  if (!opened) return errorResponse(404, "E_NOT_FOUND", "unknown artifact");
  const maxBytes = ctx.opts.maxArtifactBytes ?? 0;
  if (maxBytes > 0 && opened.size > maxBytes) {
    closeSync(opened.fd);
    return errorResponse(
      413,
      "E_ARTIFACT_TOO_LARGE",
      `artifact is ${opened.size} bytes; downloads are capped at ${maxBytes} (JAIPH_SERVE_MAX_ARTIFACT_BYTES)`,
    );
  }
  return {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": contentDisposition(opened.name),
      "content-length": String(opened.size),
    },
    body: "",
    bodyFile: { fd: opened.fd, size: opened.size },
  };
}
