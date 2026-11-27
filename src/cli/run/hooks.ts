import type { RunEmitter } from "./emitter";
import {
  runHooksForEvent,
  stepStartHookPayload,
  stepEndHookPayload,
  type MergedHookConfig,
} from "../shared/hooks";

// Interactive-run glue: wire the run emitter's lifecycle events to the
// slice-neutral hook dispatch in `../shared/hooks`. Only `jaiph run` drives an
// emitter, so this bridge stays in the run slice; the hook config, dispatch,
// and payload builders live in the shared core. Re-exported here so run-slice
// callers keep a single import site for the hook surface they use.
export {
  loadMergedHooks,
  isProjectHooksTrusted,
  runHooksForEvent,
  stepStartHookPayload,
  stepEndHookPayload,
} from "../shared/hooks";
export type { MergedHookConfig } from "../shared/hooks";

/** Subscribe to emitter events and invoke hooks for each lifecycle event. */
export function registerHooksSubscriber(
  emitter: RunEmitter,
  config: MergedHookConfig,
  inputAbs: string,
  workspaceRoot: string,
): void {
  emitter.on("step_start", (data) => {
    runHooksForEvent(config, "step_start", stepStartHookPayload(data.event, data.eventId, inputAbs, workspaceRoot));
  });

  emitter.on("step_end", (data) => {
    runHooksForEvent(config, "step_end", stepEndHookPayload(data.event, data.eventId, inputAbs, workspaceRoot));
  });

  emitter.on("run_start", (payload) => {
    runHooksForEvent(config, "run_start", payload);
  });

  emitter.on("run_end", (payload) => {
    runHooksForEvent(config, "run_end", payload);
  });
}
