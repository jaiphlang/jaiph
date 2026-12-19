import { errText } from "../errors";
import { printUsage } from "./shared/usage";
import { pathExists } from "./shared/paths";
import {
  runWorkflow,
  runTest,
  runInit,
  runUse,
  runFormat,
  runInstall,
  runCompile,
  runMcp,
} from "./commands/entries";
import { runWorkflowRunner, WORKFLOW_RUNNER_ARG, isLeaderTerminationPending } from "../runtime";
import { VERSION } from "../version";

export async function main(argv: string[]): Promise<number> {
  const [, , cmd, ...rest] = argv;
  // Internal self-spawn dispatch: the bun-compiled binary spawns itself with
  // `__workflow-runner` to enter the workflow leader. Must run before help,
  // version, or file-shorthand checks so the reserved marker never leaks into
  // user-visible paths. Excluded from `printUsage` for the same reason.
  if (cmd === WORKFLOW_RUNNER_ARG) {
    try {
      return await runWorkflowRunner(rest);
    } catch (error) {
      const message = errText(error);
      process.stderr.write(`jaiph node runner: ${message}\n`);
      return 1;
    }
  }
  if (!cmd || cmd === "--help" || cmd === "-h") {
    printUsage();
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    process.stdout.write(`jaiph ${VERSION}\n`);
    return 0;
  }
  try {
    if (cmd.endsWith(".test.jh") && pathExists(cmd)) {
      return await runTest([cmd, ...rest]);
    }
    if (cmd.endsWith(".jh") && pathExists(cmd)) {
      return runWorkflow([cmd, ...rest]);
    }
    if (cmd === "run") {
      return runWorkflow(rest);
    }
    if (cmd === "test") {
      return await runTest(rest);
    }
    if (cmd === "init") {
      return runInit(rest);
    }
    if (cmd === "use") {
      return runUse(rest);
    }
    if (cmd === "format") {
      return runFormat(rest);
    }
    if (cmd === "install") {
      return await runInstall(rest);
    }
    if (cmd === "compile") {
      return runCompile(rest);
    }
    if (cmd === "graph" || cmd === "definition" || cmd === "lsp") {
      // Lazy import keeps the eager dispatch fan-out under the analyzability cap;
      // these read-only source commands (the graph builder, go to declaration)
      // load only on demand.
      const tools = await import("./commands/source-tools");
      if (cmd === "graph") return tools.runGraph(rest);
      return cmd === "lsp" ? await tools.runLsp(rest) : tools.runDefinition(rest);
    }

    // `--mcp` is an ergonomic alias for the `mcp` subcommand (`jaiph --mcp tools.jh`).
    if (cmd === "mcp" || cmd === "--mcp") {
      return await runMcp(rest);
    }
    if (cmd === "serve") {
      // Lazy import: `serve` pulls in the OIDC/JWT auth stack (`jose`) and HTTP
      // server deps that every other command would otherwise pay to load.
      const { runServe } = await import("./commands/serve");
      return await runServe(rest);
    }
    process.stderr.write(`Unknown command: ${cmd}\n`);
    printUsage();
    return 1;
  } catch (error) {
    const message = errText(error);
    process.stderr.write(`${message}\n`);
    return 1;
  }
}

export function runCli(argv: string[]): void {
  main(argv)
    .then((code) => {
      // In the workflow leader a received SIGINT/SIGTERM is being forwarded to
      // the detached child groups and will re-raise to terminate this process by
      // signal (see `trackChildGroup`). Exiting here with a status code would
      // pre-empt that — the host call would then see a failed step instead of
      // "terminated by signal", and a signal-ignoring grandchild could outlive us.
      if (isLeaderTerminationPending()) return;
      process.exit(code);
    })
    .catch((error) => {
      const message = errText(error);
      process.stderr.write(`${message}\n`);
      if (isLeaderTerminationPending()) return;
      process.exit(1);
    });
}
