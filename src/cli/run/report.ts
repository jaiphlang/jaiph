import {
  colorPalette,
  resolveFailureDetails,
  hasFatalRuntimeStderr,
  latestRunFiles,
  failedStepArtifactPaths,
} from "../shared/errors";
import { filterTerminalText } from "../../runtime";
import { readReturnValue } from "../shared/run-meta";
import { formatElapsedDuration } from "./progress";
import type { RunEmitter } from "./emitter";

/**
 * Everything the result report reads after the runner child exits. The caller
 * owns telemetry export and clearing the progress UI before handing this over.
 */
export type RunOutcome = {
  capturedStderr: string;
  exitStatus: number;
  startedAt: number;
  runtimeEnv: Record<string, string | undefined>;
  emitter: RunEmitter;
  journalRunId: string;
  inputAbs: string;
  workspaceRoot: string;
  runDir: string | undefined;
  summaryFile: string | undefined;
  /** A pre-step host failure reason (typed entry arg) to surface over the hint. */
  preStepError?: string;
};

/**
 * Emit `run_end`, then print the PASS/FAIL footer (and, on pass, the entry
 * def's return value; on fail, the failure summary, log pointers, and failed
 * step output). Returns the resolved process exit code.
 */
export async function reportRunResult(outcome: RunOutcome): Promise<number> {
  const {
    capturedStderr, exitStatus, startedAt, runtimeEnv, emitter,
    journalRunId, inputAbs, workspaceRoot, runDir, summaryFile, preStepError,
  } = outcome;
  const elapsedMs = Date.now() - startedAt;
  const elapsedLabel = formatElapsedDuration(elapsedMs);
  const runtimeDebugEnabled = runtimeEnv.JAIPH_DEBUG === "true";
  const runtimeErrorPrinted = hasFatalRuntimeStderr(capturedStderr, runtimeDebugEnabled);
  const resolvedStatus = exitStatus !== 0 || runtimeErrorPrinted ? 1 : 0;

  emitter.emit("run_end", {
    event: "run_end",
    run_id: journalRunId,
    status: resolvedStatus,
    elapsed_ms: elapsedMs,
    timestamp: new Date().toISOString(),
    run_path: inputAbs,
    workspace: workspaceRoot,
    run_dir: runDir,
    summary_file: summaryFile,
  });

  const palette = colorPalette();
  if (resolvedStatus === 0) {
    // Match TTY spacing: tree lines use double newlines between rows; non-TTY uses single `\n` per row.
    const passPrefix = process.stdout.isTTY ? "" : "\n";
    process.stdout.write(
      `${passPrefix}${palette.green}✓ PASS${palette.reset} def main ${palette.dim}(${elapsedLabel})${palette.reset}\n`,
    );
    // Print workflow return value (if any) on its own line, separated by a blank line.
    // The runtime writes return_value.txt only when the entry def returns a value.
    const returnValue = readReturnValue(runDir);
    if (returnValue !== undefined && returnValue.length > 0) {
      const trimmed = returnValue.endsWith("\n") ? returnValue.slice(0, -1) : returnValue;
      // On a real terminal the return value (model / caller text) is filtered so
      // it cannot rewrite the PASS line or overwrite the clipboard. To a non-TTY
      // stdout (a pipe or file) it stays byte-exact, because scripts consume it.
      const toWrite = process.stdout.isTTY ? filterTerminalText(trimmed) : trimmed;
      process.stdout.write(`\n${toWrite}\n`);
    }
    return 0;
  }

  const failureDetails = resolveFailureDetails(capturedStderr, summaryFile, {
    code: exitStatus,
    runDir,
    preStepError,
  });
  process.stderr.write("\n");
  process.stderr.write(
    `${palette.red}✗ FAIL${palette.reset} def main ${palette.dim}(${elapsedLabel})${palette.reset}\n`,
  );
  if (failureDetails.shouldPrintSummaryLine) {
    process.stderr.write(`  ${failureDetails.summary}\n`);
  }
  if (runDir) {
    process.stderr.write(`  Logs: ${runDir}\n`);
    if (summaryFile) {
      process.stderr.write(`  Summary: ${summaryFile}\n`);
    }
    const fromSummary = summaryFile ? failedStepArtifactPaths(summaryFile) : {};
    const files =
      fromSummary.out !== undefined || fromSummary.err !== undefined
        ? { out: fromSummary.out, err: fromSummary.err }
        : latestRunFiles(runDir);
    if (files.out) process.stderr.write(`    out: ${files.out}\n`);
    if (files.err) process.stderr.write(`    err: ${files.err}\n`);
    if (failureDetails.failedStepOutput) {
      process.stderr.write("\n  Output of failed step:\n");
      // The failed step's captured output is untrusted model / script text;
      // strip terminal control sequences before it reaches the operator.
      for (const line of filterTerminalText(failureDetails.failedStepOutput).split("\n")) {
        process.stderr.write(`    ${line}\n`);
      }
    }
  }

  return resolvedStatus;
}
