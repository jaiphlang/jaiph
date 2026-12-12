/**
 * Live + durable event emission for the Node workflow runtime.
 *
 * Owns the `__JAIPH_EVENT__` stderr stream and `run_summary.jsonl` writes for
 * workflow/step/prompt/log events, plus the monotonic step + prompt sequence
 * counters used by both the orchestrator and the prompt pipeline.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chainHmac, CHAIN_GENESIS, CHAIN_KEY_ENV } from "./emit";
// Re-exported so the runtime reaches the chain-key env name through the emitter
// (which owns the audit chain) without a separate `./emit` import source — keeping
// `node-workflow-runtime.ts` within its analyzability import cap.
export { CHAIN_KEY_ENV } from "./emit";
import { readFilePreviewCut } from "./output-handles";
import { redactAndBound, redactCredentials } from "./redact";
import type { PromptUsage } from "./prompt-config";
import { MAX_EMBED, nowIso, PROMPT_PREVIEW_LIMIT, sanitizeName, stripOuterQuotes } from "./runtime-arg-parser";

export type Frame = {
  id: string;
  kind: string;
  name: string;
};

export type PromptStepHandle = {
  id: string;
  seq: number;
  outFile: string;
  errFile: string;
  backend: string;
  /** Run-tree model label (`default` when the backend auto-selects; empty for non-prompt steps). */
  model: string;
  startedAtMs: number;
};

export type RuntimeEventEmitterDeps = {
  runId: string;
  runDir: string;
  env: NodeJS.ProcessEnv;
  getFrameStack: () => Frame[];
  getAsyncIndices: () => number[];
  /**
   * When true, skip writing `__JAIPH_EVENT__` lines to stderr. Durable
   * `run_summary.jsonl` writes are unaffected. Set by in-process callers
   * (e.g. the test runner) that construct the runtime in their own Node
   * process and don't want event lines swamping reporter output.
   */
  suppressLiveEvents?: boolean;
};

export class RuntimeEventEmitter {
  private readonly runId: string;
  private readonly runDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly getFrameStack: () => Frame[];
  private readonly getAsyncIndices: () => number[];
  private readonly suppressLiveEvents: boolean;
  /**
   * Per-run HMAC key for the journal chain, taken from the kernel process env.
   * Never forwarded to a script/agent subprocess. Empty only for in-process
   * runs with no host-provided key (e.g. `jaiph test`), where the chain is
   * still self-consistent but no boundary verifies it.
   */
  private readonly chainKey: string;
  private stepSeq = 0;
  private promptSeq = 0;
  private prevHash: string;

  constructor(deps: RuntimeEventEmitterDeps) {
    this.runId = deps.runId;
    this.runDir = deps.runDir;
    this.env = deps.env;
    this.getFrameStack = deps.getFrameStack;
    this.getAsyncIndices = deps.getAsyncIndices;
    this.suppressLiveEvents = deps.suppressLiveEvents ?? false;
    this.chainKey = deps.env[CHAIN_KEY_ENV] ?? "";
    // Keyed genesis: even a single forged line requires the key to reproduce.
    this.prevHash = chainHmac(this.chainKey, CHAIN_GENESIS);
  }

  private serializeAndAppend(obj: Record<string, unknown>): void {
    const line = JSON.stringify({ ...obj, prev_hash: this.prevHash });
    this.prevHash = chainHmac(this.chainKey, line);
    appendRunSummaryLine(line);
  }

  allocStepSeq(): number {
    this.stepSeq += 1;
    return this.stepSeq;
  }

  emitRun(type: "RUN_START" | "RUN_END", def: string): void {
    this.serializeAndAppend({
      type,
      def,
      source: this.env.JAIPH_SOURCE_FILE ?? "",
      ts: nowIso(),
      run_id: this.runId,
      event_version: 1,
    });
  }

  /**
   * Durable-only inbox lifecycle events (`INBOX_ENQUEUE`,
   * `INBOX_DISPATCH_START`, `INBOX_DISPATCH_COMPLETE`) written through the
   * audit hash chain. The caller owns the line content; the emitter adds
   * `prev_hash` and advances the chain, so these lines verify like every other
   * journal line. There is no live `__JAIPH_EVENT__` for inbox events.
   */
  emitInbox(payload: Record<string, unknown>): void {
    this.serializeAndAppend(payload);
  }

  /**
   * Read up to `limit` bytes of a (possibly multi-megabyte) file and redact
   * credentials from the bounded slice — using the emitter's env view, which folds
   * in granted `use` values — dropping any trailing credential prefix the read may
   * have split before bounding. The runtime calls this at the cut sites that embed a
   * bounded excerpt of a longer file (a streamed leaf capture, a file-sourced prompt
   * body), so a credential straddling the read boundary is handled. See `redactAndBound`.
   */
  redactFilePreview(path: string, limit: number): string {
    const { text, cut } = readFilePreviewCut(path, limit);
    return redactAndBound(text, this.env, limit, cut);
  }

  emitStep(payload: Record<string, unknown>): void {
    const indices = this.getAsyncIndices();
    // Clone so redacting/bounding out/err below never mutates the caller's payload.
    const live: Record<string, unknown> =
      indices.length > 0 ? { ...payload, async_indices: indices } : { ...payload };
    // `out_content` / `err_content` reach here as full in-memory text (in-memory
    // callers no longer pre-cut) or an already-redacted bounded excerpt (a streamed
    // leaf, via `redactFilePreview`). Redact with the emitter's credential view THEN
    // bound to MAX_EMBED, so a credential a plain pre-cut would split is matched in
    // full first. This runs on the live `__JAIPH_EVENT__` copy as well as the durable
    // journal copy, so the live event neither grows with the full output nor carries
    // a secret cut across the MAX_EMBED boundary. Re-running on an already-redacted
    // bounded excerpt is a no-op.
    if (typeof live.out_content === "string") {
      live.out_content = redactAndBound(live.out_content, this.env, MAX_EMBED);
    }
    if (typeof live.err_content === "string") {
      live.err_content = redactAndBound(live.err_content, this.env, MAX_EMBED);
    }
    if (!this.suppressLiveEvents) {
      process.stderr.write(`__JAIPH_EVENT__ ${JSON.stringify(live)}\n`);
    }
    const durableFull: Record<string, unknown> = { ...live, event_version: 1 };
    // Redact credential values from the step `params` pairs so a secret passed as
    // a positional/named argument to a `run`/tool/script step does not land raw in
    // the journal (and thus in `GET /runs/{id}/events`). Prompt params are
    // already redacted at their source; re-running on `[REDACTED]` is a no-op, so
    // this keeps both step kinds on the same durable boundary as out/err content.
    if (Array.isArray(durableFull.params)) {
      durableFull.params = durableFull.params.map((pair) =>
        Array.isArray(pair) && pair.length === 2 && typeof pair[1] === "string"
          ? [pair[0], redactCredentials(pair[1], this.env)]
          : pair,
      );
    }
    this.serializeAndAppend(durableFull);
  }

  emitPromptEvent(
    type: "PROMPT_START" | "PROMPT_END",
    payload: {
      backend: string;
      model?: string;
      model_reason?: string;
      /** Exit status, or `"limit"` when the backend hit a usage limit. */
      status?: number | "limit";
      /** ISO 8601 reset time of a usage limit; written only when known. */
      resets_at?: string;
      preview?: string;
      /** Token usage / cost the backend reported; each field written only when present. */
      spend?: PromptUsage;
    },
  ): void {
    const stack = this.getFrameStack();
    const current = stack.length > 0 ? stack[stack.length - 1] : null;
    this.serializeAndAppend({
      type,
      ts: nowIso(),
      run_id: this.runId,
      depth: stack.length,
      step_id: current?.id ?? null,
      step_name: current?.name ?? null,
      backend: payload.backend,
      model: payload.model ?? null,
      model_reason: payload.model_reason ?? null,
      status: payload.status ?? null,
      ...(payload.resets_at !== undefined ? { resets_at: payload.resets_at } : {}),
      ...(payload.spend?.usage !== undefined ? { usage: payload.spend.usage } : {}),
      ...(payload.spend?.cost_usd !== undefined ? { cost_usd: payload.spend.cost_usd } : {}),
      // Redact then bound the preview here: the caller passes the full authored
      // prompt body (in-memory), so redacting before the cut keeps a credential
      // that would straddle the limit from leaking its head. A file-sourced body is
      // already redacted + bounded by the caller via `redactFilePreview`, so this is a
      // no-op for that path.
      preview:
        payload.preview != null ? redactAndBound(payload.preview, this.env, PROMPT_PREVIEW_LIMIT) : null,
      event_version: 1,
    });
  }

  emitPromptStepStart(
    backend: string,
    model: string,
    scopeVars: Map<string, string>,
    rawPromptSource: string,
  ): PromptStepHandle {
    this.promptSeq += 1;
    const seq = this.allocStepSeq();
    const stack = this.getFrameStack();
    const current = stack.length > 0 ? stack[stack.length - 1] : null;
    const id = `${this.runId}:${process.pid}:prompt:${this.promptSeq}`;
    const safe = sanitizeName("prompt__prompt");
    const outFile = join(this.runDir, `${String(seq).padStart(6, "0")}-${safe}.out`);
    const errFile = join(this.runDir, `${String(seq).padStart(6, "0")}-${safe}.err`);
    writeFileSync(outFile, "");
    writeFileSync(errFile, "");
    // Preview keeps the authored `${var}` placeholders rather than substituted values,
    // so the tree shows what the user wrote; concrete values live alongside in params.
    // Credential values are redacted before writing so secrets are not persisted.
    const preview = redactCredentials(
      stripOuterQuotes(rawPromptSource).replace(/\s+/g, " ").trim(),
      this.env,
    );
    const params: Array<[string, string]> = [["prompt_text", preview]];
    const seen = new Set<string>(["prompt_text"]);
    // Include named vars referenced in the prompt text.
    const refRe = /\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(rawPromptSource)) !== null) {
      const name = m[1];
      if (!seen.has(name)) {
        seen.add(name);
        const val = redactCredentials(scopeVars.get(name) ?? "", this.env);
        if (val.length > 0) params.push([name, val]);
      }
    }
    this.emitStep({
      type: "STEP_START",
      func: "prompt",
      kind: "prompt",
      name: backend,
      // Run-tree model label (`default` when the backend auto-selects; see modelForStepEvent).
      model,
      ts: nowIso(),
      status: null,
      elapsed_ms: null,
      out_file: outFile,
      err_file: errFile,
      id,
      parent_id: current?.id ?? null,
      seq,
      depth: stack.length,
      run_id: this.runId,
      params,
    });
    return { id, seq, outFile, errFile, backend, model, startedAtMs: Date.now() };
  }

  emitPromptStepEnd(prompt: PromptStepHandle, status: number, outContent: string, errContent: string): void {
    const stack = this.getFrameStack();
    const current = stack.length > 0 ? stack[stack.length - 1] : null;
    if (errContent.length > 0) {
      writeFileSync(prompt.errFile, errContent);
    }
    this.emitStep({
      type: "STEP_END",
      func: "prompt",
      kind: "prompt",
      name: prompt.backend,
      model: prompt.model,
      ts: nowIso(),
      status,
      elapsed_ms: Date.now() - prompt.startedAtMs,
      out_file: prompt.outFile,
      err_file: prompt.errFile,
      id: prompt.id,
      parent_id: current?.id ?? null,
      seq: prompt.seq,
      depth: stack.length,
      run_id: this.runId,
      params: [],
      // Both are in memory; `emitStep` redacts each before bounding to MAX_EMBED, so a
      // credential straddling the bound is matched in full rather than cut in half.
      out_content: outContent,
      err_content: status !== 0 ? errContent : "",
    });
  }

  emitLog(type: "LOG" | "LOGERR" | "LOGWARN", message: string): void {
    const depth = this.getFrameStack().length;
    const indices = this.getAsyncIndices();
    const liveBase: Record<string, unknown> = { type, message, depth };
    if (indices.length > 0) liveBase.async_indices = indices;
    if (!this.suppressLiveEvents) {
      process.stderr.write(`__JAIPH_EVENT__ ${JSON.stringify(liveBase)}\n`);
    }
    // Redact credential values from the durable log message so the persisted
    // journal shares the same boundary as step capture (`emitStep`). The live
    // event mirrors step behaviour and is left as authored.
    const payload = {
      ...liveBase,
      message: redactCredentials(message, this.env),
      ts: nowIso(),
      run_id: this.runId,
      event_version: 1,
    };
    this.serializeAndAppend(payload);
  }
}

/**
 * Append a single journal line to `run_summary.jsonl` (path from
 * `JAIPH_RUN_SUMMARY_FILE`). The emitter is the only writer of the journal, so
 * this stays module-local: every line goes through `serializeAndAppend`, which
 * adds the `prev_hash` link, so nothing can append an unchained line.
 */
function appendRunSummaryLine(line: string): void {
  const file = process.env.JAIPH_RUN_SUMMARY_FILE;
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${line}\n`, { flag: "a" });
}
