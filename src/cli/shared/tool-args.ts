import type { McpToolSpec } from "./mcp-tools";
import type { TypeExpr } from "../../prompt-schema";
import { buildTypeWorld } from "../../type-world";
import { checkEntryArg, entryWireArg, ABSENT_ARG } from "../../runtime";

/**
 * Outcome of validating a raw argument object against a tool's declared params.
 * `ok` carries the narrowed `Record<string, string>` of canonical argv strings
 * (a typed parameter's value is its canonical JSON); a `missing` / `unexpected`
 * failure names the offending keys so each transport formats its own protocol
 * error, and a `type` failure carries the `argument "<name>": …` message a typed
 * parameter produced (HTTP 400 for REST, a tool error result for MCP).
 */
export type ToolArgsResult =
  | { ok: true; args: Record<string, string> }
  | { ok: false; kind: "missing" | "unexpected"; names: string[] }
  | { ok: false; kind: "type"; message: string };

// The spec's parameter types are already expanded (named types inlined), so the
// strict entry check needs no module type world; an empty one makes `expandType`
// a no-op while reusing the exact same `checkEntryArg` the runner uses.
const EMPTY_WORLD = buildTypeWorld(new Map());

/**
 * Per-argument size cap (UTF-8 bytes) for a value passed to a run as argv. Set
 * safely under Linux's 128 KiB `MAX_ARG_STRLEN`, which rejects a longer single
 * argv entry with `E2BIG` as a *synchronous* `spawn` throw — the host launcher
 * would then clean up and rethrow, but the request never needed to spawn at all.
 * Rejecting the value here (and any value holding a NUL byte, which argv cannot
 * carry) keeps the failure a clean protocol error before any temp file is
 * written. Documented in docs/serve.md §2.
 */
export const MAX_TOOL_ARG_BYTES = 64 * 1024;

/**
 * Reject an argv value the OS cannot carry: one holding a NUL byte, or one over
 * {@link MAX_TOOL_ARG_BYTES}. Returns the `argument "<name>": …` message (so each
 * transport formats it as its own protocol error) or `null` when the value is
 * passable. Checked on the canonical argv string every parameter resolves to.
 */
function rejectUnpassableArg(name: string, value: string): string | null {
  if (value.includes("\u0000")) return `argument "${name}": must not contain a NUL byte`;
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > MAX_TOOL_ARG_BYTES) {
    return `argument "${name}": must be at most ${MAX_TOOL_ARG_BYTES} bytes (got ${bytes})`;
  }
  return null;
}

/**
 * The JSON text fed to {@link checkEntryArg} for a typed parameter's raw value. A
 * JSON value of the declared shape (object / array / number / boolean) is
 * serialised; a string that is itself the value (a `string` / enum parameter) is
 * quoted into a JSON string; any other string is taken as compatibility text that
 * already holds the JSON.
 */
function entryArgText(type: TypeExpr, value: unknown): string {
  if (typeof value === "string") {
    const stringValued = type.kind === "enum" || (type.kind === "scalar" && type.type === "string");
    return stringValued ? JSON.stringify(value) : value;
  }
  return JSON.stringify(value);
}

/**
 * The param-validation rule shared by the REST create-run endpoint and the MCP
 * `tools/call` handler. Every untyped parameter must be present as a string; a
 * typed parameter accepts a JSON value of its declared shape (or a string holding
 * that JSON) and goes through the strict entry check so canonicalisation and
 * errors are identical to the runner's. An optional parameter (`name: T?`) may be
 * omitted. No key outside the declared set is allowed. On success the returned
 * args are the canonical argv strings handed to the run.
 */
export function validateToolArgs(spec: McpToolSpec, raw: Record<string, unknown>): ToolArgsResult {
  // A defaulted parameter (parameter defaults) is an optional entry slot — an
  // omitted one takes its default at the run — so it joins the optional set here.
  const optional = new Set([...(spec.optionalParams ?? []), ...(spec.defaultParams ?? [])]);
  const missing = spec.params.filter((p) => {
    const v = raw[p];
    if (spec.paramTypes?.[p] === undefined) return typeof v !== "string";
    // A typed parameter may be any JSON value, but must be present unless optional.
    // `null` reads as absent (the client declining an optional parameter).
    return v == null && !optional.has(p);
  });
  if (missing.length > 0) return { ok: false, kind: "missing", names: missing };
  const unexpected = Object.keys(raw).filter((k) => !spec.params.includes(k));
  if (unexpected.length > 0) return { ok: false, kind: "unexpected", names: unexpected };

  const args: Record<string, string> = {};
  for (const p of spec.params) {
    const declared = spec.paramTypes?.[p];
    const v = raw[p];
    // Reject the reserved absent-argument marker supplied as a value, before any
    // omitted slot is later filled with that same marker — the host uses it out of
    // band to signal an omitted entry argument, so a caller must never send it as
    // data (it would forge an omitted argument on the wire).
    if (v === ABSENT_ARG) return { ok: false, kind: "type", message: `argument "${p}": must not be the reserved absent-argument marker` };
    if (declared === undefined) {
      const value = v as string;
      const unpassable = rejectUnpassableArg(p, value);
      if (unpassable) return { ok: false, kind: "type", message: unpassable };
      args[p] = value;
      continue;
    }
    // An omitted optional typed parameter (absent or null) is left out; the run
    // binds it as absent. A required one that is absent/null was already reported.
    if (v == null) continue;
    const res = checkEntryArg(EMPTY_WORLD, "", p, declared, entryArgText(declared, v));
    if (!res.ok) return { ok: false, kind: "type", message: res.error };
    // The positional wire form the run binds: a string / enum value is raw text,
    // any other value is canonical JSON (matching `jaiph run` and `bindEntryArgs`).
    const wire = entryWireArg(res.type, res.value);
    // Reject a canonical argv value the OS cannot carry (a NUL byte, or over the
    // per-argument byte cap) before any temp file is written — both transports
    // surface this as their own protocol error (REST 400, MCP tool error).
    const unpassable = rejectUnpassableArg(p, wire);
    if (unpassable) return { ok: false, kind: "type", message: unpassable };
    args[p] = wire;
  }
  return { ok: true, args };
}

/**
 * The positional argv a validated argument map produces for the run. Parameters
 * are passed by position; an omitted optional parameter is the explicit
 * {@link ABSENT_ARG} marker (never `""`, which is now a present empty string for a
 * `string?`). A trailing absent marker is dropped so the entry binds it as absent
 * by a short argv; a non-trailing one stays an {@link ABSENT_ARG} slot, which the
 * entry binder also reads as absent.
 */
export function positionalToolArgs(spec: McpToolSpec, args: Record<string, string>): string[] {
  const optional = new Set([...(spec.optionalParams ?? []), ...(spec.defaultParams ?? [])]);
  const out = spec.params.map((p) => (p in args ? args[p]! : ABSENT_ARG));
  while (out.length > 0 && out[out.length - 1] === ABSENT_ARG && optional.has(spec.params[out.length - 1]!)) {
    out.pop();
  }
  return out;
}
