import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildRuntimeGraph, resolveDefRef, resolveScriptRef, type RuntimeGraph } from "./graph";
import type { ModuleGraph } from "../../transpiler";
import { NodeWorkflowRuntime, type MockBodyDef } from "./node-workflow-runtime";
import { canonicalText, type RecordValue, type TestBindings, type TestCallResult } from "./schema";
import type { MockPromptArm, MockResponse } from "./mock";
import type { Expr, MatchArmDef, TestBlockDef, TestStepDef } from "../../types";
import { canonicalizeTripleQuotedString } from "../../parser";

/** `diff` marks `error` detail lines as an expect_equal `-` / `+` diff, so only those are coloured. */
type TestResult = { pass: boolean; error?: string; diff?: boolean };

type RunStep = Extract<TestStepDef, { type: "test_run_def" }>;

/**
 * A test call to a script (`const xs = m.names()`): run it as the def-body
 * `const` call it stands for, so a typed script's checked record or list binds
 * exactly as in a def. A failure carries the step's error, like a def's.
 */
async function runScriptCall(runtime: NodeWorkflowRuntime, step: RunStep, bindings: TestBindings): Promise<TestCallResult> {
  const value: Expr = { kind: "call", callee: { value: step.defRef, loc: step.loc }, ...(step.args ? { args: step.args } : {}) };
  const r = await runtime.evalTestConst(bindings, { type: "const", name: "__jaiph_test_call", value, loc: step.loc });
  if (!r.ok) return { status: r.status || 1, output: "", error: r.error };
  return { status: 0, output: "", returnValue: r.text, ...(r.record !== undefined ? { returnRecord: r.record } : {}) };
}

type MockRefStep = Extract<TestStepDef, { type: "test_mock_def" | "test_mock_script" }>;

/**
 * Resolve the second argument of an `expect_*` step. Returns the literal value
 * when the step was authored with a quoted string, or looks up `varName` in
 * `vars` when the step was authored with a bare identifier referring to a
 * `test_const`. Returns an `Error` (not throws) so callers can surface a clear
 * test failure rather than crashing the run.
 */
function resolveExpectArg(
  vars: Map<string, string>,
  literal: string,
  varName: string | undefined,
): string | Error {
  if (varName === undefined) return literal;
  if (!vars.has(varName)) {
    return new Error(`expect: undefined const "${varName}" (declare it earlier in the test block)`);
  }
  return vars.get(varName)!;
}

/** The concatenated `.out` artifacts of a run, or undefined when the run dir cannot be read. */
function readOutArtifacts(runDir: string): string | undefined {
  try {
    return readdirSync(runDir)
      .filter((f) => f.endsWith(".out"))
      .sort()
      .map((f) => readFileSync(join(runDir, f), "utf8"))
      .join("");
  } catch {
    return undefined;
  }
}

/** A value for a failure line: a value over 200 characters is cut to its first 200, with its length. */
function shortValue(value: string): string {
  return value.length <= 200 ? value : `${value.slice(0, 200)}… (${value.length} chars)`;
}

/**
 * Why a failed step failed, for the `✗` line: the runtime error (a script's stderr,
 * a `fail` message, a typed-result check), else the step's output. One line stays
 * inline; more become indented detail lines, the last 20 when longer. Each line is
 * cut like a value, so one huge line (minified JSON) does not flood the terminal.
 */
function failureReason(text: string): string {
  const lines = text.trim().split("\n");
  if (lines[0] === "") return "";
  if (lines.length === 1) return `: ${shortValue(lines[0]!)}`;
  const kept = lines.slice(-20);
  const cut = lines.length - kept.length;
  return [":", ...(cut > 0 ? [`    … (${cut} earlier lines)`] : []), ...kept.map((l) => `    ${shortValue(l)}`)].join("\n");
}

function resolveMockBodies(
  graph: RuntimeGraph,
  entryFile: string,
  mockSteps: MockRefStep[],
): Map<string, MockBodyDef> {
  const bodies = new Map<string, MockBodyDef>();
  for (const step of mockSteps) {
    const ref = step.ref;
    const loc = { line: 1, col: 1 };
    let key: string | null = null;
    if (step.type === "test_mock_def") {
      const resolved = resolveDefRef(graph, entryFile, { value: ref, loc });
      if (resolved) key = `${resolved.filePath}::${resolved.def.name}`;
    } else if (step.type === "test_mock_script") {
      const resolved = resolveScriptRef(graph, entryFile, ref);
      if (resolved) key = `${resolved.filePath}::${resolved.script.name}`;
    }
    let mockDef: MockBodyDef;
    if (step.type === "test_mock_script") {
      mockDef = { kind: "shell", body: step.body, params: step.params, line: step.loc.line };
    } else {
      mockDef = { kind: "steps", steps: step.steps, params: step.params, line: step.loc.line };
    }
    if (key) {
      bodies.set(key, mockDef);
    } else {
      // Fallback: use raw ref (for local refs within the same file)
      bodies.set(ref, mockDef);
    }
  }
  return bodies;
}

/**
 * A mock arm response is either a single-line `"…"` (only `\"` is an escape,
 * like every single-line string) or a `"""` block, which the parser stores in
 * the internal escaped form; that form is decoded in one pass. Non-literal arm
 * bodies (a bare identifier, a call, or a `fail`) keep their source text, as the
 * string form did.
 */
function decodeMockArmResponse(arm: MatchArmDef): string {
  const body = arm.body;
  if (body.kind === "fail") return `fail ${body.message}`;
  if (body.kind === "call") {
    const args = (body.args ?? [])
      .map((a) =>
        a.kind === "var" ? a.name
        : a.kind === "record_lit" ? "{…}"
        : a.kind === "coalesce" ? `${a.coalesce.source} ?? …`
        : a.raw,
      )
      .join(", ");
    return `${body.callee.value}(${args})`;
  }
  if (body.kind === "var") return body.name;
  if (body.tripleQuoted) {
    const raw = canonicalizeTripleQuotedString(body.raw);
    return raw.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (body.raw.length >= 2 && body.raw.startsWith('"') && body.raw.endsWith('"')) {
    return body.raw.slice(1, -1).replace(/\\"/g, '"');
  }
  return body.raw;
}

function buildMockArms(
  step: Extract<TestStepDef, { type: "test_mock_prompt_block" }>,
): MockPromptArm[] {
  const line = step.loc.line;
  return step.arms.map((arm): MockPromptArm => {
    const response = decodeMockArmResponse(arm);
    if (arm.pattern.kind === "string_literal") return { kind: "string", pattern: arm.pattern.value, response, line };
    if (arm.pattern.kind === "regex") return { kind: "regex", pattern: arm.pattern.source, response, line };
    return { kind: "wildcard", response, line };
  });
}

async function runTestBlock(
  block: TestBlockDef,
  testFileAbs: string,
  workspaceRoot: string,
  scriptsDir: string,
  graph: RuntimeGraph,
  extraEnv: Record<string, string>,
): Promise<TestResult> {
  const tmpDir = mkdtempSync(join(tmpdir(), "jaiph-test-block-"));
  try {
    const mockResponses: MockResponse[] = [];
    let mockArmsJson = "";
    const mockRefs: Array<Extract<TestStepDef, { type: "test_mock_def" | "test_mock_script" }>> = [];
    // Every binding's text (what `expect_*` compares) in `vars`; a typed capture
    // or field read also keeps its record / array value in `records`.
    const bindings: TestBindings = { vars: new Map(), records: new Map() };
    const vars = bindings.vars;
    const bind = (name: string, text: string, record?: RecordValue): void => {
      vars.set(name, text);
      if (record !== undefined) bindings.records.set(name, record);
      else bindings.records.delete(name);
    };

    // Collect mock setup. Walk in source order so that `const` bindings declared
    // before a `mock prompt <ident>` are available when the response is resolved.
    for (const step of block.steps) {
      if (step.type === "comment" || step.type === "blank_line") {
        continue;
      }
      if (step.type === "test_const") {
        bind(step.name, step.value);
        continue;
      }
      if (step.type === "test_mock_prompt") {
        if (step.responseVar !== undefined) {
          if (!vars.has(step.responseVar)) {
            return {
              pass: false,
              error: `mock prompt: undefined const "${step.responseVar}" (declare it earlier in the test block)`,
            };
          }
          mockResponses.push({ response: vars.get(step.responseVar)!, line: step.loc.line });
        } else {
          mockResponses.push({ response: step.response, line: step.loc.line });
        }
      }
      if (step.type === "test_mock_prompt_block") {
        mockArmsJson = JSON.stringify(buildMockArms(step));
      }
      if (step.type === "test_mock_def" || step.type === "test_mock_script") {
        mockRefs.push(step);
      }
    }

    // Encode sequential mock responses as JSON for the in-process runtime queue.
    const mockResponsesJson = mockResponses.length > 0 && !mockArmsJson
      ? JSON.stringify(mockResponses)
      : "";

    const newRuntime = (): NodeWorkflowRuntime => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        JAIPH_TEST_MODE: "1",
        JAIPH_WORKSPACE: workspaceRoot,
        JAIPH_RUNS_DIR: join(tmpDir, ".jaiph", "runs"),
        JAIPH_SCRIPTS: scriptsDir,
        // `jaiph test --env` grants `use` keys the same way `jaiph run` does,
        // but there is no pre-flight: an ungranted `use` key is simply absent
        // in the script spawn. Only the grant NAMES go on the env; the VALUES
        // are handed to the runtime off-env via `grantValues` below, so an
        // `--env` value never lands on the runtime env object. Set the grant
        // list unconditionally so an inherited grant never leaks from a parent.
        JAIPH_ENV_GRANT: Object.keys(extraEnv).join(","),
      };
      // `jaiph test` is meant to be deterministic and fast: a prompt that
      // returns non-zero (e.g. no matching mock arm) should fail the test
      // immediately rather than wait through the production retry schedule
      // (~2h41m). Tests that intentionally exercise the retry behaviour can
      // override this by setting JAIPH_PROMPT_RETRY explicitly.
      if (env.JAIPH_PROMPT_RETRY === undefined) {
        env.JAIPH_PROMPT_RETRY = "0";
      }
      if (mockArmsJson) {
        env.JAIPH_MOCK_PROMPT_ARMS_JSON = mockArmsJson;
        delete env.JAIPH_MOCK_RESPONSES_JSON;
      } else if (mockResponsesJson) {
        env.JAIPH_MOCK_RESPONSES_JSON = mockResponsesJson;
        delete env.JAIPH_MOCK_PROMPT_ARMS_JSON;
      }
      return new NodeWorkflowRuntime(graph, {
        env,
        cwd: workspaceRoot,
        mockBodies: resolveMockBodies(graph, testFileAbs, mockRefs),
        suppressLiveEvents: true,
        grantValues: extraEnv,
      });
    };

    // Execute test steps
    for (const step of block.steps) {
      if (step.type === "comment" || step.type === "blank_line") {
        continue;
      }
      if (step.type === "test_mock_prompt" || step.type === "test_mock_prompt_block" ||
          step.type === "test_mock_def" ||
          step.type === "test_mock_script" ||
          step.type === "test_const") {
        continue; // Already processed above
      }

      if (step.type === "test_read") {
        // `const deep = out.tiers.deep`: the def-body `const` step over the test bindings.
        const read = await newRuntime().evalTestConst(bindings, { type: "const", name: step.name, value: step.value, loc: step.loc });
        if (!read.ok) return { pass: false, error: `const ${step.name}: ${read.error}` };
        bind(step.name, read.text, read.record);
        continue;
      }

      if (step.type === "test_run_def") {
        const runtime = newRuntime();
        const isScript = resolveScriptRef(graph, testFileAbs, step.defRef) !== null;
        const result = isScript
          ? await runScriptCall(runtime, step, bindings)
          : await runtime.runNamedDef(step.defRef, step.args ?? [], bindings);
        // Resolve the captured value following production call-capture semantics.
        // Only an explicit `const X = call(…)` binding introduces a variable; there is no
        // implicit alias — `expect_*` must reference an explicitly-captured name.
        if (step.captureName) {
          if (result.status === 0 && result.returnRecord !== undefined) {
            // A typed record / array result: its canonical JSON, the text `${r}` gives.
            bind(step.captureName, canonicalText(result.returnRecord), result.returnRecord);
          } else if (result.status === 0 && result.returnValue) {
            bind(step.captureName, result.returnValue);
          } else if (result.status !== 0 && result.error) {
            bind(step.captureName, result.error.trim());
          } else {
            // No explicit return — read all .out artifact files (matches bash harness semantics).
            bind(step.captureName, readOutArtifacts(runtime.getRunDir()) ?? result.output);
          }
        }
        if (!step.allowFailure && result.status !== 0) {
          const head = `${isScript ? "script" : "def"} exited with status ${result.status}`;
          return { pass: false, error: head + failureReason(result.error || result.output || "") };
        }
        continue;
      }

      if (step.type === "test_expect_contain") {
        if (!vars.has(step.variable)) {
          return { pass: false, error: `expect_contain: undefined variable "${step.variable}" (capture it first with: const ${step.variable} = run …)` };
        }
        const value = vars.get(step.variable) ?? "";
        const substring = resolveExpectArg(vars, step.substring, step.substringVar);
        if (substring instanceof Error) return { pass: false, error: substring.message };
        if (!value.includes(substring)) {
          return {
            pass: false,
            error: `expect_contain failed: "${step.variable}" (${value.length} chars) does not contain "${substring}"`,
          };
        }
        continue;
      }

      if (step.type === "test_expect_not_contain") {
        if (!vars.has(step.variable)) {
          return { pass: false, error: `expect_not_contain: undefined variable "${step.variable}" (capture it first with: const ${step.variable} = run …)` };
        }
        const value = vars.get(step.variable) ?? "";
        const substring = resolveExpectArg(vars, step.substring, step.substringVar);
        if (substring instanceof Error) return { pass: false, error: substring.message };
        if (value.includes(substring)) {
          return {
            pass: false,
            error: `expect_not_contain failed: "${step.variable}" contains "${substring}"`,
          };
        }
        continue;
      }

      if (step.type === "test_expect_equal") {
        if (!vars.has(step.variable)) {
          return { pass: false, error: `expect_equal: undefined variable "${step.variable}" (capture it first with: const ${step.variable} = run …)` };
        }
        const value = vars.get(step.variable) ?? "";
        const expected = resolveExpectArg(vars, step.expected, step.expectedVar);
        if (expected instanceof Error) return { pass: false, error: expected.message };
        if (value !== expected) {
          return {
            pass: false,
            error: `expect_equal failed:\n    - ${shortValue(expected)}\n    + ${shortValue(value)}`,
            diff: true,
          };
        }
        continue;
      }
    }

    return { pass: true };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function runTestFile(
  moduleGraph: ModuleGraph,
  workspaceRoot: string,
  scriptsDir: string,
  blocks: TestBlockDef[],
  extraEnv: Record<string, string> = {},
): Promise<number> {
  const testFileAbs = moduleGraph.entryFile;
  const bold = "\x1b[1m";
  const reset = "\x1b[0m";
  const red = "\x1b[31m";
  const green = "\x1b[32m";
  const dim = "\x1b[2m";
  const colorEnabled = process.env.NO_COLOR === undefined;
  const displayName = basename(testFileAbs);

  const writeExpectEqualDetailLine = (line: string, diff: boolean): void => {
    if (!colorEnabled || !diff) {
      process.stdout.write(`${line}\n`);
      return;
    }
    const minus = /^(\s*)- (.*)$/;
    const plus = /^(\s*)\+ (.*)$/;
    const m = minus.exec(line);
    if (m) {
      process.stdout.write(`${m[1]}${dim}- ${m[2]}${reset}\n`);
      return;
    }
    const p = plus.exec(line);
    if (p) {
      process.stdout.write(`${p[1]}${red}+ ${p[2]}${reset}\n`);
      return;
    }
    process.stdout.write(`${line}\n`);
  };

  process.stdout.write(`${bold}testing${reset} ${displayName}\n`);

  // Build the runtime view of the already-loaded module graph once for the
  // entire test file. The graph depends only on testFileAbs and its import
  // closure, which are constant across all blocks and steps within a single
  // runTestFile call. If a future test step mutates imported files on disk
  // mid-run, a manual rebuild would be needed — but that is not a supported
  // pattern today.
  const graph = buildRuntimeGraph(moduleGraph, workspaceRoot);

  let total = 0;
  let failed = 0;
  const failedNames: string[] = [];
  let lastFailureHadDetailLines = false;

  for (const block of blocks) {
    total += 1;
    const start = Date.now();
    const result = await runTestBlock(block, testFileAbs, workspaceRoot, scriptsDir, graph, extraEnv);
    const elapsed = Math.floor((Date.now() - start) / 1000);

    process.stdout.write(`  \u25b8 ${block.description}\n`);
    if (result.pass) {
      lastFailureHadDetailLines = false;
      process.stdout.write(`  ${green}\u2713${reset} ${dim}${elapsed}s${reset}\n`);
    } else {
      failed += 1;
      failedNames.push(block.description);
      const [errorLine, ...detailLines] = (result.error ?? "unknown error").split("\n");
      process.stdout.write(`  ${red}\u2717${reset} ${errorLine} ${dim}${elapsed}s${reset}\n`);
      for (const dl of detailLines) {
        if (dl.length === 0) continue;
        writeExpectEqualDetailLine(dl, result.diff === true);
      }
      lastFailureHadDetailLines = detailLines.length > 0;
      if (detailLines.length > 0) {
        process.stdout.write("\n");
      }
    }
  }

  if (failed > 0) {
    if (lastFailureHadDetailLines) {
      process.stdout.write("\n");
    }
    process.stdout.write(`\n${bold}${red}\u2717 ${failed} / ${total} test(s) failed${reset}\n`);
    for (const name of failedNames) {
      process.stdout.write(`  - ${name}\n`);
    }
    return 1;
  }
  process.stdout.write(`${bold}${green}\u2713 ${total} test(s) passed${reset}\n`);
  return 0;
}
