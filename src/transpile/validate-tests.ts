import type { Diagnostics } from "../diagnostics";
import type { Def, Expr, jaiphModule, StepDef, TestBlockDef } from "../types";
import { validateDef, type DefScopeModuleCtx } from "./validate-def-scope";

/**
 * A test block's calls, captures, and field reads as the def body they stand
 * for, so the def-body validator checks them with its own rules and messages:
 * typed arguments, unknown names, field paths. A test `const` string binds an
 * untyped value; its text is literal, never interpolated, so it stands in as `""`.
 */
function testBlockAsDef(tb: TestBlockDef): Def {
  const steps: StepDef[] = [];
  for (const step of tb.steps) {
    if (step.type === "test_const") {
      steps.push({ type: "const", name: step.name, value: { kind: "literal", raw: '""' }, loc: step.loc });
    } else if (step.type === "test_read") {
      steps.push({ type: "const", name: step.name, value: step.value, loc: step.loc });
    } else if (step.type === "test_run_def") {
      const body: Expr = { kind: "call", callee: { value: step.defRef, loc: step.loc }, ...(step.args ? { args: step.args } : {}) };
      steps.push(step.captureName ? { type: "const", name: step.captureName, value: body, loc: step.loc } : { type: "exec", body, loc: step.loc });
    }
  }
  return { name: "test", params: [], comments: [], steps, loc: tb.loc };
}

/**
 * A test calls any def of an imported module, exported or not (the runner
 * resolves it directly), so the def-body check sees every imported def as exported.
 */
function testModuleCtx(modCtx: DefScopeModuleCtx): DefScopeModuleCtx {
  const cache = new Map<string, jaiphModule>();
  for (const [path, mod] of modCtx.baseCtx.importedAstCache) {
    cache.set(path, mod && { ...mod, exports: [...mod.exports, ...mod.defs.map((d) => d.name)] });
  }
  const refCtx = { ...modCtx.baseCtx.refCtx, importedAstCache: cache };
  return { ...modCtx, baseCtx: { ...modCtx.baseCtx, refCtx, importedAstCache: cache } };
}

/**
 * Validate `*.test.jh` test blocks: reject mixing block-form and queued
 * prompt mocks, and check that every name referenced by a mock/expect step
 * is in scope (declared earlier in the same block). Split out of
 * `validate.ts` to keep that file under the analyzability line cap.
 */
export function validateTestBlocks(
  diag: Diagnostics,
  ast: jaiphModule,
  tests: TestBlockDef[],
  modCtx: DefScopeModuleCtx,
): void {
  const testCtx = testModuleCtx(modCtx);
  for (const tb of tests) {
    validateDef(testBlockAsDef(tb), testCtx, new Set(), new Map(), true);

    // Reject mixing `mock prompt { … }` with queued `mock prompt "…"` /
    // `mock prompt <const>` in one test block — previously the queue entries
    // were silently ignored when a block was present, so authored mocks
    // could mask bugs by going unused.
    diag.capture(() => {
      let blockStep: { loc: { line: number; col: number } } | undefined;
      let queueStep: { loc: { line: number; col: number } } | undefined;
      for (const step of tb.steps) {
        if (step.type === "test_mock_prompt_block" && !blockStep) blockStep = step;
        if (step.type === "test_mock_prompt" && !queueStep) queueStep = step;
        if (blockStep && queueStep) break;
      }
      if (blockStep && queueStep) {
        const loc = blockStep.loc.line > queueStep.loc.line ? blockStep.loc : queueStep.loc;
        diag.error(
          ast.filePath,
          loc.line,
          loc.col,
          "E_VALIDATE",
          'cannot mix "mock prompt { … }" with queued "mock prompt …" in one test block; choose one style',
        );
      }
    });

    const inScope = new Set<string>();
    for (const step of tb.steps) {
      diag.capture(() => {
        if (step.type === "test_const" || step.type === "test_read") {
          inScope.add(step.name);
          return;
        }
        if (step.type === "test_run_def") {
          if (step.captureName) inScope.add(step.captureName);
          return;
        }
        if (step.type === "test_mock_prompt" && step.responseVar) {
          if (!inScope.has(step.responseVar)) {
            diag.error(
              ast.filePath,
              step.loc.line,
              step.loc.col,
              "E_VALIDATE",
              `mock prompt: undefined name "${step.responseVar}" (declare it earlier with: const ${step.responseVar} = "…")`,
            );
          }
          return;
        }
        if (
          step.type === "test_expect_contain" ||
          step.type === "test_expect_not_contain" ||
          step.type === "test_expect_equal"
        ) {
          if (!inScope.has(step.variable)) {
            diag.error(
              ast.filePath,
              step.loc.line,
              step.loc.col,
              "E_VALIDATE",
              `${step.type.replace("test_", "")}: undefined name "${step.variable}" (capture it first with: const ${step.variable} = run …)`,
            );
          }
          const refName =
            step.type === "test_expect_equal" ? step.expectedVar : step.substringVar;
          if (refName !== undefined && !inScope.has(refName)) {
            diag.error(
              ast.filePath,
              step.loc.line,
              step.loc.col,
              "E_VALIDATE",
              `${step.type.replace("test_", "")}: undefined name "${refName}" (declare it earlier with: const ${refName} = "…")`,
            );
          }
        }
      });
    }
  }
}
