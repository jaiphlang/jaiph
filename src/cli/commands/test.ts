import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, extname } from "node:path";
import { basename } from "node:path";
import { buildScriptsFromGraph, walkTestFiles, loadModuleGraph } from "../../transpiler";
import { errText, jaiphError } from "../../errors";
import { detectWorkspaceRoot, type WorkspaceOwnershipSeam } from "../shared/paths";
import { hasHelpFlag, parseArgs, resolveEnvPairs } from "../shared/usage";
import { runTestFile } from "../../runtime";

const TEST_USAGE =
  "Usage: jaiph test [--workspace <dir>] [--env KEY[=VALUE]]... [path]\n\n" +
  "Run *.test.jh modules. With no path, discovers every *.test.jh under the workspace\n" +
  "root. With a directory, runs every *.test.jh underneath (recursive). With a single\n" +
  "*.test.jh file, runs only that file.\n\n" +
  "  --workspace <dir> workspace root for import resolution (default: auto-detect).\n" +
  "  --env KEY=VALUE grant KEY to matching script and named-prompt `use` / `env` clauses\n" +
  "                  (repeatable); --env KEY forwards the host value. Unlike jaiph run,\n" +
  "                  a requested key that is not granted does not fail the test — the key\n" +
  "                  is simply absent in the subprocess env.\n" +
  "  -h, --help      show this help\n\n" +
  "Example:\n" +
  "  jaiph test ./e2e/say_hello.test.jh\n";

/** Internal seam so tests can simulate another user's uid during workspace detection. */
export interface RunTestOptions {
  ownershipSeam?: WorkspaceOwnershipSeam;
}

/**
 * Validate a `--workspace` value the same way `jaiph run` does: the path must
 * exist and be a directory. Returns the resolved root, or writes a specific
 * message to stderr and returns `null` so the caller can exit non-zero.
 */
function resolveWorkspaceFlag(workspace: string): string | null {
  const workspaceRoot = resolve(workspace);
  if (!existsSync(workspaceRoot)) {
    process.stderr.write(`--workspace path does not exist: ${workspaceRoot}\n`);
    return null;
  }
  if (!statSync(workspaceRoot).isDirectory()) {
    process.stderr.write(`--workspace path is not a directory: ${workspaceRoot}\n`);
    return null;
  }
  return workspaceRoot;
}

export async function runTest(rest: string[], opts: RunTestOptions = {}): Promise<number> {
  if (hasHelpFlag(rest)) {
    process.stdout.write(TEST_USAGE);
    return 0;
  }
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(rest, "test");
  } catch (err) {
    process.stderr.write(`${errText(err)}\n`);
    return 1;
  }
  const { positional, env, workspace } = parsed;
  const input = positional[0];
  const runArgs = positional.slice(1);
  const seam = opts.ownershipSeam;
  const workspaceFlag = workspace ? resolveWorkspaceFlag(workspace) : undefined;
  if (workspace && workspaceFlag === null) {
    return 1;
  }
  // `--env` grants `use` keys to script spawns (bare KEY still resolves the
  // host value and fails E_ENV_MISSING when unset). There is no `use`
  // pre-flight in the test lane: an ungranted key is absent in the spawn.
  let extraEnv: Record<string, string>;
  try {
    extraEnv = resolveEnvPairs(env, process.env);
  } catch (err) {
    process.stderr.write(`${errText(err)}\n`);
    return 1;
  }

  if (!input) {
    const workspaceRoot = workspaceFlag ?? detectWorkspaceRoot(process.cwd(), seam);
    const testFiles = walkTestFiles(workspaceRoot);
    if (testFiles.length === 0) {
      process.stderr.write("jaiph test: no *.test.jh files found (nothing to do)\n");
      return 0;
    }
    let exitCode = 0;
    for (const testFile of testFiles) {
      const code = await runSingleTestFile(testFile, workspaceRoot, runArgs, extraEnv);
      if (code !== 0) exitCode = code;
    }
    return exitCode;
  }

  const inputAbs = resolve(input);
  const inputStat = statSync(inputAbs);
  const ext = extname(inputAbs);

  if (inputStat.isDirectory()) {
    const testFiles = walkTestFiles(inputAbs);
    if (testFiles.length === 0) {
      process.stderr.write("jaiph test: no *.test.jh files found (nothing to do)\n");
      return 0;
    }
    const workspaceRoot = workspaceFlag ?? detectWorkspaceRoot(inputAbs, seam);
    let exitCode = 0;
    for (const testFile of testFiles) {
      const code = await runSingleTestFile(testFile, workspaceRoot, runArgs, extraEnv);
      if (code !== 0) exitCode = code;
    }
    return exitCode;
  }

  if (!inputStat.isFile() || ext !== ".jh") {
    process.stderr.write("jaiph test expects a .jh or *.test.jh file or directory\n");
    return 1;
  }

  const isTestFile = basename(inputAbs).endsWith(".test.jh");
  if (isTestFile) {
    const workspaceRoot = workspaceFlag ?? detectWorkspaceRoot(dirname(inputAbs), seam);
    return await runSingleTestFile(inputAbs, workspaceRoot, runArgs, extraEnv);
  }

  process.stderr.write(
    "jaiph test requires a *.test.jh file. Example:\n" +
      "  test \"...\" { mock prompt \"response\"; const r = w.main(); expect_contain r \"...\"; }\n",
  );
  return 1;
}

export async function runSingleTestFile(
  testFileAbs: string,
  workspaceRoot: string,
  _runArgs: string[],
  extraEnv: Record<string, string> = {},
): Promise<number> {
  const graph = loadModuleGraph(testFileAbs, workspaceRoot);
  const ast = graph.modules.get(graph.entryFile)!.ast;
  if (!ast.tests || ast.tests.length === 0) {
    throw jaiphError(ast.filePath, 1, 1, "E_PARSE", "test file must contain at least one test block");
  }

  // Build imported modules to extract scripts (needed for script steps)
  const outDir = mkdtempSync(join(tmpdir(), "jaiph-test-"));
  try {
    /** Only compile the test module and its imports — not every `.jh` under the workspace. */
    const { scriptsDir } = buildScriptsFromGraph(graph, outDir);
    return await runTestFile(graph, workspaceRoot, scriptsDir, ast.tests, extraEnv);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}
