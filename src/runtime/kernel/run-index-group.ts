// Run-tree container node for one `fold` round / comprehension element. Split out
// of `node-workflow-runtime.ts` (analyzability line cap). A fold round and a
// comprehension element each get their OWN node labelled `[i]` (kind `fold` /
// `comprehension`), and the body's steps run as its children keeping their real
// names — rather than every inner step being relabelled to the index. The node is
// where the per-round/element grouping lives in the live run tree, `run_summary.jsonl`
// (its STEP_START/STEP_END carry `index`), OTEL spans, and serve run trees.

import type { RuntimeEventEmitter, Frame } from "./runtime-event-emitter";
import type { StepResult } from "./runtime-mock";
import type { FieldResult } from "./build-literal";
import { nowIso } from "./runtime-arg-parser";

/** How an `[i]` round / element node closes: its child outcome's status and captured output. */
export type IndexGroupOutcome = { status: number; out: string; err: string; outFile: string; errFile: string };

/** Close a fold round's `[i]` node from the round's StepResult. */
export function foldRoundOutcome(r: StepResult): IndexGroupOutcome {
  return { status: r.status, out: r.output ?? "", err: r.error ?? "", outFile: r.outFile ?? "", errFile: r.errFile ?? "" };
}

/** Close a comprehension element's `[i]` node from the element's FieldResult. */
export function comprehensionElementOutcome(fr: FieldResult): IndexGroupOutcome {
  if (fr.ok) return { status: 0, out: fr.output ?? "", err: "", outFile: "", errFile: "" };
  const r = fr.result;
  return { status: r.status ?? 1, out: r.output ?? "", err: r.error ?? "", outFile: r.outFile ?? "", errFile: r.errFile ?? "" };
}

/** The runtime state the container node emits against: the step emitter, the current
 *  frame stack (push/pop around the body so children nest), and the run id. */
export type IndexGroupDeps = { emitter: RuntimeEventEmitter; frameStack: Frame[]; runId: string };

/**
 * Emit the `[index]` container node, run the body as its children, and close the
 * node with the child outcome's status and captured output (a failing round's leaf
 * output is mirrored onto the node, as a `def` carries its failing child's). `run`'s
 * own result is returned unchanged.
 */
export async function runIndexGroup<T>(
  deps: IndexGroupDeps,
  groupKind: "fold" | "comprehension",
  index: number,
  outcome: (r: T) => IndexGroupOutcome,
  run: () => Promise<T>,
): Promise<T> {
  const { emitter, frameStack, runId } = deps;
  const seq = emitter.allocStepSeq();
  const parentId = frameStack.length > 0 ? frameStack[frameStack.length - 1]!.id : null;
  const id = `${runId}:${process.pid}:${seq}`;
  const depth = frameStack.length;
  const name = `[${index}]`;
  frameStack.push({ id, kind: groupKind, name });
  const started = Date.now();
  emitter.emitStep({
    type: "STEP_START",
    func: groupKind,
    kind: groupKind,
    name,
    index,
    ts: nowIso(),
    status: null,
    elapsed_ms: null,
    out_file: "",
    err_file: "",
    id,
    parent_id: parentId,
    seq,
    depth,
    run_id: runId,
    params: [],
  });
  let result: T;
  try {
    result = await run();
  } finally {
    frameStack.pop();
  }
  const o = outcome(result);
  emitter.emitStep({
    type: "STEP_END",
    func: groupKind,
    kind: groupKind,
    name,
    index,
    ts: nowIso(),
    status: o.status,
    elapsed_ms: Date.now() - started,
    out_file: o.outFile,
    err_file: o.errFile,
    id,
    parent_id: parentId,
    seq,
    depth,
    run_id: runId,
    params: [],
    // The child outcome's captured output is in memory; `emitStep` redacts each
    // field before bounding to MAX_EMBED, so a credential that would straddle the
    // bound is matched in full rather than cut in half.
    out_content: o.out,
    err_content: o.status !== 0 ? o.err : "",
  });
  return result;
}
