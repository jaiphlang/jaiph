export type StepEvent = {
  type: "STEP_START" | "STEP_END";
  func: string;
  kind: string;
  name: string;
  /** Effective prompt model (empty for non-prompt steps or when the backend auto-selects). */
  model: string;
  ts: string;
  status: number | null;
  elapsed_ms: number | null;
  out_file: string;
  err_file: string;
  id: string;
  parent_id: string | null;
  seq: number | null;
  depth: number | null;
  run_id: string;
  /** Ordered list of [key, value] pairs for step parameters (workflow/prompt/script). */
  params: Array<[string, string]>;
  /** True when this step was dispatched by the inbox. */
  dispatched: boolean;
  /** Inbox channel name when dispatched. */
  channel: string;
  /** Stdout content embedded in the event so the CLI can display it without file access. */
  out_content: string;
  /** Stderr content embedded in the event for failed steps. */
  err_content: string;
  /** Chain of 1-based async branch indices (one per nested `run async` level). */
  async_indices: number[];
  /** 0-based round / element index for a `fold` / `comprehension` container node (else null). */
  index: number | null;
};

export type LogEvent = {
  type: "LOG" | "LOGERR" | "LOGWARN";
  message: string;
  depth: number;
  /** Chain of 1-based async branch indices (one per nested `run async` level). */
  async_indices: number[];
};

function parseAsyncIndices(parsed: Record<string, unknown>): number[] {
  const raw = parsed.async_indices;
  if (!Array.isArray(raw)) return [];
  const indices: number[] = [];
  for (const v of raw) {
    if (typeof v === "number") indices.push(v);
  }
  return indices;
}

const PREFIX = "__JAIPH_EVENT__ ";

export function parseLogEvent(line: string): LogEvent | undefined {
  // The marker must be at the very START of the line. The runner emits each
  // event as its own line beginning with PREFIX; accepting a mid-line marker
  // let any raw stderr writer (e.g. model text echoed by a diagnostic) forge an
  // event. See CHANGELOG "prompt answer text must not be able to forge events".
  if (!line.startsWith(PREFIX)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(line.slice(PREFIX.length)) as Record<string, unknown>;
    if (!parsed || (parsed.type !== "LOG" && parsed.type !== "LOGERR" && parsed.type !== "LOGWARN")) {
      return undefined;
    }
    return {
      type: parsed.type as "LOG" | "LOGERR" | "LOGWARN",
      message: typeof parsed.message === "string" ? parsed.message.replace(/^(?:\r?\n)+/, "") : "",
      depth: typeof parsed.depth === "number" ? parsed.depth : 0,
      async_indices: parseAsyncIndices(parsed),
    };
  } catch {
    return undefined;
  }
}

export function parseStepEvent(line: string): StepEvent | undefined {
  // The marker must be at the very START of the line (see parseLogEvent): a
  // mid-line marker is treated as plain stderr text, not an event.
  if (!line.startsWith(PREFIX)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(line.slice(PREFIX.length)) as Partial<StepEvent>;
    if (!parsed || (parsed.type !== "STEP_START" && parsed.type !== "STEP_END")) {
      return undefined;
    }
    if (typeof parsed.kind !== "string" || typeof parsed.name !== "string" || typeof parsed.func !== "string") {
      return undefined;
    }
    const paramsRaw = parsed.params;
    let params: Array<[string, string]> = [];
    if (Array.isArray(paramsRaw)) {
      for (const entry of paramsRaw) {
        if (Array.isArray(entry) && entry.length >= 2 && typeof entry[0] === "string" && typeof entry[1] === "string") {
          params.push([entry[0], entry[1]]);
        }
      }
    }
    return {
      type: parsed.type,
      func: parsed.func,
      kind: parsed.kind,
      name: parsed.name,
      model: typeof parsed.model === "string" ? parsed.model : "",
      ts: typeof parsed.ts === "string" ? parsed.ts : "",
      status: typeof parsed.status === "number" ? parsed.status : null,
      elapsed_ms: typeof parsed.elapsed_ms === "number" ? parsed.elapsed_ms : null,
      out_file: typeof parsed.out_file === "string" ? parsed.out_file : "",
      err_file: typeof parsed.err_file === "string" ? parsed.err_file : "",
      id: typeof parsed.id === "string" ? parsed.id : "",
      parent_id: typeof parsed.parent_id === "string" ? parsed.parent_id : null,
      seq: typeof parsed.seq === "number" ? parsed.seq : null,
      depth: typeof parsed.depth === "number" ? parsed.depth : null,
      run_id: typeof parsed.run_id === "string" ? parsed.run_id : "",
      params,
      dispatched: (parsed as Record<string, unknown>).dispatched === true,
      channel: typeof (parsed as Record<string, unknown>).channel === "string" ? (parsed as Record<string, unknown>).channel as string : "",
      out_content: typeof (parsed as Record<string, unknown>).out_content === "string" ? (parsed as Record<string, unknown>).out_content as string : "",
      err_content: typeof (parsed as Record<string, unknown>).err_content === "string" ? (parsed as Record<string, unknown>).err_content as string : "",
      async_indices: parseAsyncIndices(parsed as Record<string, unknown>),
      index: typeof (parsed as Record<string, unknown>).index === "number" ? (parsed as Record<string, unknown>).index as number : null,
    };
  } catch {
    return undefined;
  }
}
