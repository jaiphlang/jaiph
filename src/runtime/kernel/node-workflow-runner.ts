import { basename } from "node:path";
import { errText } from "../../errors";
import { writeFileSync } from "node:fs";
import { loadModuleGraph, readModuleGraph } from "../../transpiler";
import { buildRuntimeGraph } from "./graph";
import { NodeWorkflowRuntime } from "./node-workflow-runtime";
import { readEnvGrantFile, ENV_GRANT_FILE_ENV } from "./env-grant-file";
import { readChainKeyFile, CHAIN_KEY_FILE_ENV } from "./chain-key-file";

/**
 * Internal argv marker dispatched from `main` (src/cli/index.ts) to route the
 * remaining args here. Defined once so the CLI dispatcher and the spawn site
 * in `workflow-launch.ts` cannot drift.
 */
export const WORKFLOW_RUNNER_ARG = "__workflow-runner";

interface RunnerArgs {
  metaFile: string;
  sourceFile: string;
  defName: string;
  runArgs: string[];
}

function parseRunnerArgs(positional: string[]): RunnerArgs {
  const metaFile = positional[0] ?? "";
  const sourceFile = positional[1] ?? process.env.JAIPH_SOURCE_ABS ?? "";
  const defName = positional[2] ?? "main";
  const runArgs = positional.slice(3);
  if (!metaFile || !sourceFile) {
    throw new Error("node-workflow-runner requires meta file and source file");
  }
  return { metaFile, sourceFile, defName, runArgs };
}

/**
 * Run the workflow leader with the post-dispatch positional args
 * `[metaFile, sourceFile, defName, ...runArgs]`.
 *
 * Callable from `src/cli/index.ts` when the reserved `__workflow-runner` argv
 * arrives, so the bun-compiled binary self-spawns into the runner without
 * needing a separate `node-workflow-runner.js` script on disk.
 *
 * `JAIPH_SCRIPTS` is always set by the host launcher (`launchHostRun`), so the
 * runner never has to derive the scripts dir from a built-script path.
 */
export async function runWorkflowRunner(positional: string[]): Promise<number> {
  const { metaFile, sourceFile, defName, runArgs } = parseRunnerArgs(positional);
  process.env.JAIPH_SOURCE_FILE = basename(sourceFile);
  const workspaceRoot = process.env.JAIPH_WORKSPACE || undefined;
  const graphFile = process.env.JAIPH_MODULE_GRAPH_FILE;
  const moduleGraph = graphFile ? readModuleGraph(graphFile) : loadModuleGraph(sourceFile, workspaceRoot);
  const graph = buildRuntimeGraph(moduleGraph);
  // Read the `--env` grant VALUE map off-process (never from the leader env),
  // then drop the pointer so no script/prompt child inherits even the path.
  const grantValues = readEnvGrantFile(process.env[ENV_GRANT_FILE_ENV]);
  delete process.env[ENV_GRANT_FILE_ENV];
  // Same off-process hand-off for the per-run audit-chain key: read it into
  // memory (never onto `process.env`, so it stays off the leader's exec-time
  // environment), remove the file, and drop the pointer.
  const chainKey = readChainKeyFile(process.env[CHAIN_KEY_FILE_ENV]);
  delete process.env[CHAIN_KEY_FILE_ENV];
  const runtime = new NodeWorkflowRuntime(graph, { env: process.env, cwd: process.cwd(), grantValues, chainKey });
  const status = await runtime.runRoot(defName, runArgs);
  writeFileSync(
    metaFile,
    `status=${status}\nrun_dir=${runtime.getRunDir()}\nsummary_file=${runtime.getSummaryFile()}\n`,
    "utf8",
  );
  return status;
}

if (require.main === module) {
  runWorkflowRunner(process.argv.slice(2))
    .then((status) => process.exit(status))
    .catch((err) => {
      process.stderr.write(`jaiph node runner: ${errText(err)}\n`);
      process.exit(1);
    });
}
