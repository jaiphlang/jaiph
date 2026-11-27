import type { ChildProcess } from "node:child_process";
import { formatRunningBottomLine } from "./progress";
import {
  createStderrParser,
  registerTTYSubscriber,
  tickNonTTYHeartbeat,
  nonTTYHeartbeatTickMs,
  wireStreams,
  type TTYContext,
} from "./stderr-handler";
import type { RunEmitter } from "./emitter";

export type ProgressSession = {
  /**
   * Flush the trailing partial stderr line, stop the timer/heartbeat interval,
   * and clear the TTY bottom status line. Call once after the child exits.
   */
  stop(): void;
};

/**
 * Own the interactive progress UI for one piped runner child: the TTY
 * subscriber, the running-timer (TTY) or heartbeat (non-TTY) interval, and the
 * stderr stream wiring. The caller keeps `run_start` / `run_end` emission and
 * result reporting; this module owns only the live rendering between launch and
 * exit.
 */
export function startProgressSession(
  child: ChildProcess,
  emitter: RunEmitter,
  opts: { isTTY: boolean; colorEnabled: boolean; startedAt: number },
): ProgressSession {
  const ctx: TTYContext = {
    isTTY: opts.isTTY,
    colorEnabled: opts.colorEnabled,
    startedAt: opts.startedAt,
    runningInterval: undefined,
    nonTTYHeartbeatInterval: undefined,
    nonTTYHeartbeatStep: null,
  };
  registerTTYSubscriber(emitter, ctx);

  if (opts.isTTY) {
    ctx.runningInterval = setInterval(() => {
      const elapsedSec = (Date.now() - opts.startedAt) / 1000;
      process.stdout.write("\r" + formatRunningBottomLine("main", elapsedSec) + "[K");
    }, 1000);
  } else {
    const hbMs = nonTTYHeartbeatTickMs();
    ctx.nonTTYHeartbeatInterval = setInterval(() => {
      tickNonTTYHeartbeat(ctx);
    }, hbMs);
  }

  const splitter = wireStreams(child, createStderrParser(emitter), ctx);

  return {
    stop() {
      splitter.flush();
      if (ctx.runningInterval !== undefined) {
        clearInterval(ctx.runningInterval);
        ctx.runningInterval = undefined;
        process.stdout.write("\r[K");
      }
      if (ctx.nonTTYHeartbeatInterval !== undefined) {
        clearInterval(ctx.nonTTYHeartbeatInterval);
        ctx.nonTTYHeartbeatInterval = undefined;
      }
    },
  };
}
