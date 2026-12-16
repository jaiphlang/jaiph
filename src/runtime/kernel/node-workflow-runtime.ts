import { errText } from "../../errors";
import { appendFileSync, copyFileSync, createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { inlineScriptName, moduleScriptFileName, nestedScriptName } from "../../inline-script-name";
import {
  canonicalizeTripleQuotedString,
  MODULE_FIELDS,
  parseNestedCallArg,
  parseStringComprehension,
  scanStringComprehensions,
  literalText,
  scanInlineCaptures,
  shebangForLang,
} from "../../parser";
import type { Arg, CatchBody, Coalesce, Condition, Def, DefMetadata, Expr, LocalDecl, MatchExprDef, PromptDef, StepDef } from "../../types";
import {
  executePrompt,
  modelForStepEvent,
  promptBodyOffArgv,
  resolveConfig,
  resolveModel,
  resolvePromptConfig,
  resolvePromptStepName,
  type PromptSource,
} from "./prompt";
import { buildStepDisplayParamPairs } from "./format-params";
import { asyncHandleYieldsRecord, resolveScriptRef, resolveDefRef, resolvePromptRef, type RuntimeGraph } from "./graph";
import { interpolateDefMetadata, resolveModuleMetadata, type ConfigRefReader } from "../../config";
import { extractJson, checkValue, bindTypedCapture, bindAbsent, bindEntryArgs, clearName, bindText, bindValue, canonicalText, describeSchema, materializeTypedParams, resolveReturnsSchema, buildTypeWorld, withTestBindings, ABSENT_ARG, type RecordValue, type ScalarValue, type TestBindings, type TestCallResult, type TestReadResult, type TypeWorld } from "./schema";
import { bindTypedConst, coalesceLiteralText, literalScalar, readRecordText, readRecordValue, readTypedValue, recordPathResolver, wholeInterpolationPath, parseFieldPath, resolveIndexNames, splitsBaseText, STRING_COALESCE_SRC } from "./record-path";
import type { PathHop } from "../../field-path";
import type { SchemaField, TypeExpr } from "../../prompt-schema";
import { buildLiteralValue, buildFieldValue, buildModuleConsts, moduleConstRecords, RECLIT_FIELD_CAPTURE, type LiteralBuildHost, type BuildResult, type FieldResult, type ModuleConsts } from "./build-literal";
import { runIndexGroup, foldRoundOutcome, comprehensionElementOutcome, type IndexGroupOutcome } from "./run-index-group";
import { conditionHasCall, evalCondition, patternMatches, whenFilterHolds, type CondHost } from "./condition-eval";
import {
  decodeCallArgLiteral,
  interpolate,
  MAX_EMBED,
  MAX_RECURSION_DEPTH,
  nowIso,
  PROMPT_PREVIEW_LIMIT,
  sanitizeName,
} from "./runtime-arg-parser";
import { runScriptProcess, runTypedScript, type StdinSource, type StepIO } from "./script-process";
import {
  OutputHandles,
  forceValue,
  handleStdinSource,
  BARE_HANDLE_RE,
} from "./output-handles";
import { applyMetadataScope } from "./config-env-table";
import { RuntimeEventEmitter, CHAIN_KEY_ENV, type Frame } from "./runtime-event-emitter";
import { createStepIdleOutputWarn } from "./step-idle-warn";
import { parseMaxSteps, maxStepsTrippedMessage } from "./max-steps";
import { executeMockBodyDef, dispatchTypedScriptMock, dispatchTypedDefMock, checkDefReturn, mockParamDef, type MockBodyDef, type StepResult } from "./runtime-mock";
import { resetMockResponses } from "./mock";
import { buildScriptEnv, parseEnvGrant } from "./env-allowlist";
import {
  defaultPromptSleep,
  formatRetryDelay,
  isPromptRetryAbortError,
  resolvePromptRetryDelays,
  summarizeError,
} from "./prompt-retry";

export type { MockBodyDef } from "./runtime-mock";

// Re-exported so the spawn-spy unit tests that drive whole workflows
// (script-env, stdin, module-record) keep a single import site; the seam itself
// lives with the spawn in `script-process.ts`.
export { _scriptSpawn } from "./script-process";

// Re-exported for the handle unit tests; the async-handle subsystem itself
// lives in `output-handles.ts`.
export { formatInvalidAsyncHandleError } from "./output-handles";

/**
 * Error surfaced when a `send` step executes with no enclosing def context on
 * the stack. Defensive: the parser only accepts `send` inside a def body and
 * `executeDef` always pushes a context, so this is not reachable through the
 * normal compile+run path — exported so the operator-facing wording (`def`, not
 * the retired `workflow` noun) is pinned by a unit test.
 */
export const SEND_OUTSIDE_DEF_CONTEXT_ERROR = "send is only valid inside def execution context";

const DEFAULT_INBOX_DISPATCH_LIMIT = 1000;

function resolveInboxDispatchLimit(env: NodeJS.ProcessEnv): number {
  const raw = env.JAIPH_INBOX_MAX_DISPATCH;
  if (raw === undefined || raw === "") return DEFAULT_INBOX_DISPATCH_LIMIT;
  if (!/^[0-9]+$/.test(raw)) return DEFAULT_INBOX_DISPATCH_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_INBOX_DISPATCH_LIMIT;
  return n;
}

type Scope = {
  filePath: string;
  vars: Map<string, string>;
  /**
   * Async output handles bound in this scope, keyed by variable name and held
   * OUT OF BAND from `vars` (whose values are plain captured strings). A name is
   * a handle iff it is present here; a string in `vars` is never interpreted as
   * a handle. On force, `resolveHandleVar` deletes the entry here and writes the
   * resolved value into `vars` — so a result that happens to be `__JAIPH_HANDLE__N`
   * stays a literal. Cloned (not shared) wherever `vars` is copied into a child
   * scope, so a child's force never mutates the parent's binding.
   */
  handles?: Map<string, string>;
  /**
   * Record-typed bindings (typed prompt captures, `const r2 = r`) held out of
   * band from `vars`. The parsed, canonical value is walked on every field read,
   * so `${r}` / `${r.a.b}` never re-parse JSON; a name is bound in exactly one of
   * `vars` / `handles` / `records`. Cloned wherever `vars` is copied to a child.
   */
  records?: Map<string, RecordValue>;
  /**
   * Names bound to a `number` / `boolean` value (a typed parameter, a `for` /
   * comprehension / `fold` element, `const m = n`), held next to their text: the
   * name's canonical text stays in `vars` for every text read (interpolation,
   * arguments, env, conditions), and the typed value here is what a record /
   * array literal copies, so `{ n: n }` is `{"n":3}`, never `{"n":"3"}`. Written
   * only through `bindValue` / `bindText`, which keep both in step. Cloned wherever
   * `vars` is copied.
   */
  scalars?: Map<string, ScalarValue>;
  /**
   * Names bound in this scope to an absent optional value (`T?`), held out of
   * band from `vars` / `records` so a present-empty value (`""`, `[]`, `{}`) is
   * never confused with absence (optional values). A `const name = r.user.name`
   * that resolved absent, or a `: T?` def call that returned absent, lands here;
   * a later `name ?? default` then yields the default. A name is in at most one of
   * `vars` / `handles` / `records` / `absent`. Cloned wherever `vars` is copied.
   */
  absent?: Set<string>;
  env: NodeJS.ProcessEnv;
  /** Declared parameter names for the active workflow or rule. */
  declaredParamNames?: string[];
  /**
   * Nested (def-local) declarations registered so far in this def body:
   * `script` / `def` / named `prompt`. Populated sequentially as `local_decl`
   * steps execute, so a name resolves only after its declaration and shadows a
   * module-level symbol of the same name.
   */
  locals?: Map<string, LocalDecl>;
  /** Each nested `def` / `prompt`'s scope snapshot at its declaration line (lexical scope); copied with `locals`. */
  closures?: Map<string, Scope>;
};

/** A `${path ?? default}` coalesce interpolation inside a string (optional values). */
const STRING_COALESCE_RE = new RegExp(STRING_COALESCE_SRC, "g");

/** Name a nested declaration binds in its enclosing def scope. */
function localDeclName(decl: LocalDecl): string {
  if (decl.kind === "script") return decl.script.name;
  if (decl.kind === "def") return decl.def.name;
  return decl.prompt.name;
}

/**
 * A block-local child scope for an `if` / `else` / `for` / `catch` / `recover`
 * body. `vars` and `locals` are copied so a nested `const` / capture / iterator
 * / `script` / `def` / `prompt` declared inside the body is visible for the rest
 * of that body but does not leak past it — mirroring the validator's block
 * scope, so a shadow inside a branch never overwrites the enclosing binding.
 */
/** Clone a scope's out-of-band handle map so a child never mutates the parent's. */
function cloneHandles(scope: Scope): Map<string, string> | undefined {
  return scope.handles ? new Map(scope.handles) : undefined;
}

/** Clone a scope's typed-value map minus `dropped` names (parameters a child rebinds). */
function cloneWithout<V>(map: Map<string, V> | undefined, dropped: readonly string[] = []): Map<string, V> | undefined {
  if (!map) return undefined;
  const out = new Map(map);
  for (const name of dropped) out.delete(name);
  return out;
}

/** A nested prompt's view of the enclosing records, typed scalars, and absences: its parameters shadow them. */
function typedWithout(scope: Scope, params: readonly string[]): Pick<Scope, "records" | "scalars" | "absent"> {
  const absent = scope.absent ? new Set([...scope.absent].filter((n) => !params.includes(n))) : undefined;
  return { records: cloneWithout(scope.records, params), scalars: cloneWithout(scope.scalars, params), absent };
}

function blockChildScope(scope: Scope): Scope {
  return {
    ...scope,
    vars: new Map(scope.vars),
    handles: cloneHandles(scope),
    records: scope.records ? new Map(scope.records) : undefined,
    scalars: cloneWithout(scope.scalars),
    absent: scope.absent ? new Set(scope.absent) : undefined,
    locals: scope.locals ? new Map(scope.locals) : undefined,
    closures: scope.closures ? new Map(scope.closures) : undefined,
  };
}

/** Register a nested decl; a `def` / `prompt` closes over `scope` as of now, itself included (recursion). */
function declareLocal(scope: Scope, decl: LocalDecl): void {
  const name = localDeclName(decl);
  (scope.locals ??= new Map()).set(name, decl);
  if (decl.kind === "script") return;
  const closure = blockChildScope(scope);
  (closure.closures ??= new Map()).set(name, closure);
  (scope.closures ??= new Map()).set(name, closure);
}

// `StdinSource` (how a `stdin <value> -> script()` connect feeds its child) and
// `StepIO` (the per-step stdout/stderr tee plus the idle-kill signal) are owned
// by `script-process.ts`, where the spawn consumes them.

type InboxMsg = {
  channel: string;
  content: string;
  sender: string;
  seqPadded: string;
};

type WorkflowContext = {
  defName: string;
  routes: Map<string, string[]>;
  queue: InboxMsg[];
  defMeta?: DefMetadata;
};

/** Classified result of running an `exec` step body under its catch/recover policy. */
type ExecOutcome = { kind: "value" | "swallowed" | "terminal"; result: StepResult };

/** The value / failure a producing expression settles to (an element / literal field). */
type ProducerResult =
  | { ok: true; value: string; output: string; record?: RecordValue; absent?: boolean }
  | { ok: false; result: StepResult; output: string };

export class NodeWorkflowRuntime {
  private readonly env: NodeJS.ProcessEnv;
  private readonly cwd: string;
  private readonly graph: RuntimeGraph;
  private _typeWorld?: TypeWorld;
  private readonly runId: string;
  private readonly runDir: string;
  private readonly summaryFile: string;
  private readonly emitter: RuntimeEventEmitter;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private stack: Frame[] = [];
  private asyncFrameStack = new AsyncLocalStorage<Frame[]>();
  private asyncIndicesStorage = new AsyncLocalStorage<number[]>();
  /** Display-name override for the next managed step a branch creates: an `async`
   *  record-literal field sets it to the field path so the child step reads as the
   *  field, not the callee ref. `executeManagedStep` consumes and clears it. */
  private stepLabelOverride = new AsyncLocalStorage<string | undefined>();
  /** Monotonic branch index for `async` record-literal fields (cosmetic run-tree subscript). */
  private literalAsyncIndex = 0;
  /** Module record / array literal consts, built once per run by `prepareModuleConsts` (no run-tree step). */
  private moduleConsts: ModuleConsts | undefined;
  /**
   * Concurrency gate shared by every `async` branch of a record / array literal
   * field and a list comprehension (`run.max_async`, default 8). A branch starts
   * (its promise is created) in input order, then waits here for a slot; waiting
   * branches acquire slots FIFO, so they begin in input order as slots free up.
   * `async` *statements* (`run async`) have their own implicit-join semantics and
   * are not gated here.
   */
  private asyncSlots?: { max: number; active: number; waiters: (() => void)[] };
  private inboxSeq = 0;
  /**
   * Root def-context stack for the synchronous (non-async-branch) execution
   * path. Each `async ref(...)` branch runs against its OWN copy carried in
   * `asyncDefCtxStack` so a branch's current def (the `send` sender, and the
   * def-level `agent.model` / `run.recover_limit` an interleaved branch reads)
   * never leaks across branches. Mirrors the per-branch frame stack
   * (`asyncFrameStack`); the copied array holds the same `WorkflowContext`
   * objects, so route lookup and queue delivery stay shared while "which def is
   * on top" is isolated. Read/written only through `getDefCtxStack()`.
   */
  private defCtxStack: WorkflowContext[] = [];
  private asyncDefCtxStack = new AsyncLocalStorage<WorkflowContext[]>();
  private readonly mockBodies: Map<string, MockBodyDef>;
  /** The async-handle registry plus the recover-merge counter (output-handles.ts). */
  private readonly handles = new OutputHandles();
  private readonly abortController = new AbortController();
  /**
   * Optional max-step circuit breaker (`JAIPH_MAX_STEPS`, `0` = disabled).
   * `stepsExecuted` counts every executed non-trivia step across the whole run
   * (loop iterations and nested/recursive calls included); once it exceeds
   * `maxSteps` the run is aborted. See `max-steps.ts`.
   */
  private readonly maxSteps: number;
  private stepsExecuted = 0;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * Retry schedule for transport-failure backoff in `runPromptStep`. Resolved
   * lazily from constructor opt or env on first prompt; cached thereafter so
   * the same workflow run uses a single (validated) schedule and a parse
   * failure does not get re-thrown per attempt.
   */
  private cachedPromptRetryDelays: number[] | undefined;
  private cachedPromptRetryError: Error | undefined;
  private readonly promptRetryDelaysOverride: readonly number[] | undefined;
  /**
   * The `--env` grant VALUE map — the only source of granted `use` values.
   * Passed in off-process (never on `this.env`): the CLI writes the values to a
   * grant file and the runner reads them here (see `env-grant-file.ts`). Ungranted
   * host keys are absent from both this map and the runner env. A script's / named
   * prompt's granted `use` key resolves against this map, gated by `envGrantKeys`.
   */
  private readonly grantValues: Record<string, string>;
  /** Keys the operator granted via `--env` (`JAIPH_ENV_GRANT`, see env-allowlist.ts). */
  private readonly envGrantKeys: Set<string>;

  private getFrameStack(): Frame[] {
    return this.asyncFrameStack.getStore() ?? this.stack;
  }

  private getDefCtxStack(): WorkflowContext[] {
    return this.asyncDefCtxStack.getStore() ?? this.defCtxStack;
  }

  private getAsyncIndices(): number[] {
    return this.asyncIndicesStorage.getStore() ?? [];
  }

  /** Run `fn` as an interleaved async branch: its own copy of the frame stack, the
   *  async-index chain (`index` appended), and the def-context stack, so a branch's
   *  state never leaks across siblings. Shared by `async` captures / statements and
   *  `async` record-literal fields. */
  private runInAsyncBranch<T>(index: number, fn: () => Promise<T>): Promise<T> {
    return this.asyncFrameStack.run([...this.getFrameStack()], () =>
      this.asyncIndicesStorage.run([...this.getAsyncIndices(), index], () =>
        this.asyncDefCtxStack.run([...this.getDefCtxStack()], fn)),
    );
  }

  /**
   * Bind an async handle to a scope variable out of band from `vars`. The var
   * name is removed from `scope.vars` so a stale captured string can never
   * shadow the handle, and the handle lives only in `scope.handles` — where a
   * captured string can never land, which is the whole point of the fix.
   */
  private bindHandle(scope: Scope, name: string, handleId: string): void {
    // A handle shadowing an enclosing binding of the same name leaves no stale
    // text, record, typed scalar, or absence behind.
    clearName(scope, name);
    (scope.handles ??= new Map()).set(name, handleId);
  }

  /**
   * True when a step result represents an executed `return` statement (as
   * opposed to falling off the end of a body). A `return "…"` sets an eager
   * `returnValue`; a `return <call>()` propagates an output handle via
   * `valueFile` with no eager value — both mean "this body returned", which
   * `if`/`for`/`catch`/`recover` bodies must detect to stop and propagate.
   */
  private stepReturned(r: StepResult): boolean {
    return r.returnValue !== undefined || r.valueFile !== undefined;
  }

  /**
   * The typed value a `return r` / `return r.a.b` / `return n` names, when the
   * whole-string literal is one interpolation of a binding whose value is a
   * record, array, number, or boolean (a `number` / `boolean` keeps its JSON type
   * this way, so `const m = f()` of a `def f(): number` binds `3`, not `"3"`).
   * `undefined` for a string leaf or an untyped path — the caller then propagates
   * only the text. An untyped def's result is stripped back to a string in
   * `executeDef` / `executeLocalDef`.
   */
  private recordForWholeInterp(scope: Scope, decodedRaw: string): RecordValue | undefined {
    const path = wholeInterpolationPath(decodedRaw);
    if (path === undefined) return undefined;
    const { base, hops } = this.pathHops(scope, path);
    const value = readTypedValue(scope, base, hops);
    return value !== undefined && value !== null && typeof value !== "string" ? value : undefined;
  }

  /**
   * Split a field path into its base and hops, resolving every `[name]` index to
   * the name's current value (from `vars` / `env`) so the record walker only ever
   * sees concrete index text. A digit-literal index is left as-is; an unresolvable
   * name becomes `""`, which the walker treats as out of range (absent).
   */
  private pathHops(scope: Scope, path: string): { base: string; hops: PathHop[] } {
    const { base, hops } = parseFieldPath(path);
    const resolved = resolveIndexNames(hops, (n) => scope.vars.get(n) ?? scope.env?.[n]);
    return { base, hops: resolved };
  }

  /** Drop a propagated record when the def is untyped (its return widens to a string). */
  private widenUntypedReturn(def: Def, r: StepResult): StepResult {
    if (def.returnType !== undefined || r.returnRecord === undefined) return r;
    const { returnRecord, ...rest } = r;
    return rest;
  }

  /**
   * Bind a capture `name` from a completed call: a typed value (a typed script's
   * checked record, a number / boolean element) binds typed via `bindValue` (so
   * `name.field` reads walk a record); otherwise the forced string goes into
   * `vars`. Either binding clears the other so a rebind never leaves a stale value
   * of the wrong kind.
   */
  private bindCapture(scope: Scope, name: string, record: RecordValue | undefined, text: string): void {
    if (record !== undefined) bindValue(scope, name, record);
    else bindText(scope, name, text);
  }

  /** Resolve a handle value to the string it represents. Updates scope var in place. */
  private async resolveHandleVar(scope: Scope, varName: string): Promise<StepResult> {
    const handleId = scope.handles?.get(varName);
    if (handleId === undefined) return { status: 0, output: "", error: "" };
    const result = await this.handles.resolve(handleId);
    // Consume the binding: the name now holds a plain string value, so a
    // forced value of `__JAIPH_HANDLE__N` stays a literal on any later read.
    scope.handles!.delete(varName);
    if (result.status === 0) {
      // A resolved `async load()` on a typed script yields a record, bound into
      // `records` so `${name.field}` and dot access read the parsed value.
      this.bindCapture(scope, varName, result.returnRecord, forceValue(result));
    } else {
      scope.vars.set(varName, "");
    }
    return result;
  }

  /**
   * Resolve an `if` / `match` subject to its value: a plain identifier, deep
   * record field access (`r.a.b.c`, walked from `scope.records`, no `JSON.parse`),
   * or the builtin `module` record.
   */
  private async resolveSubjectValue(
    scope: Scope,
    subject: string,
  ): Promise<{ ok: true; value: string } | { ok: false; result: StepResult }> {
    const { base, hops } = this.pathHops(scope, subject);
    // The builtin `module` record follows the file, not scope vars/env: never
    // read `scope.vars` / `scope.env` for it. An unknown field fails the step
    // (defensive — the compiler already rejects it); it does not become "".
    if (base === "module") {
      const field = hops[0]?.kind === "field" ? hops[0].name : undefined;
      try {
        return { ok: true, value: this.resolveModuleField(scope.filePath, field) };
      } catch (err) {
        return { ok: false, result: { status: 1, output: "", error: errText(err) } };
      }
    }
    if (scope.handles?.has(base)) {
      const hr = await this.resolveHandleVar(scope, base);
      if (hr.status !== 0) return { ok: false, result: hr };
    }
    const recText = readRecordText(scope, base, hops);
    if (recText !== undefined) return { ok: true, value: recText };
    // A dotted / indexed subject on a non-record base is compiler-rejected; "" is defensive.
    const baseVal = scope.vars.get(base) ?? scope.env?.[base] ?? "";
    return { ok: true, value: hops.length === 0 ? baseVal : "" };
  }

  /**
   * Read an optional source (`name` or a dotted path) to its presence and value
   * (optional values). A name in `scope.absent`, or a field path that walks to an
   * absent segment, is `present: false`. A present record / array, number, or
   * boolean returns its typed value as `record`; a present string returns `text`.
   * A `??` uses this to tell present-empty (`""`, `[]`, `{}`) apart from absence.
   */
  private readOptionalSource(
    scope: Scope,
    source: string,
  ): { present: false } | { present: true; record?: RecordValue; text?: string } {
    const { base, hops } = this.pathHops(scope, source);
    if (scope.absent?.has(base)) return { present: false };
    if (base === "module") {
      const field = hops[0]?.kind === "field" ? hops[0].name : undefined;
      return { present: true, text: this.resolveModuleField(scope.filePath, field) };
    }
    if (scope.records?.has(base) || (hops.length === 0 && scope.scalars?.has(base)) || splitsBaseText(hops)) {
      const v = readTypedValue(scope, base, hops);
      if (v === undefined) return { present: false };
      if (v !== null && typeof v !== "string") return { present: true, record: v };
      return { present: true, text: canonicalText(v) };
    }
    if (hops.length === 0 && scope.vars.has(base)) {
      return { present: true, text: scope.vars.get(base)! };
    }
    if (hops.length === 0 && scope.env?.[base] !== undefined) {
      return { present: true, text: scope.env[base]! };
    }
    // An unknown base is treated as absent; the compiler already proved the source.
    return { present: false };
  }

  /**
   * Evaluate `<source> ?? <default>` to its definite value (optional values).
   * When the source is present the stored value is used (a record / array carries
   * through as `record`); when absent the default is evaluated. A string / number /
   * boolean literal default is interpolated; a name default resolves its binding;
   * a record / array literal default is built with `build-literal.ts`.
   */
  private async resolveCoalesce(
    scope: Scope,
    coalesce: Coalesce,
  ): Promise<{ ok: true; value: string; record?: RecordValue } | { ok: false; result: StepResult }> {
    // Force a handle-valued base so an optional path through a resolved async
    // record reads the parsed value (rare, but keeps the model consistent).
    const base = parseFieldPath(coalesce.source).base;
    if (scope.handles?.has(base)) {
      const hr = await this.resolveHandleVar(scope, base);
      if (hr.status !== 0) return { ok: false, result: hr };
    }
    const presence = this.readOptionalSource(scope, coalesce.source);
    if (presence.present) {
      if (presence.record !== undefined) {
        return { ok: true, value: canonicalText(presence.record), record: presence.record };
      }
      return { ok: true, value: presence.text ?? "" };
    }
    return this.resolveCoalesceDefault(scope, coalesce.default);
  }

  /**
   * Resolve a `??` / fold-`INIT` default to its value. A string / number /
   * boolean literal default is interpolated; a name default resolves its binding
   * (a record carries through as `record`); a record / array literal default is
   * built with `build-literal.ts`. Shared by `resolveCoalesce` and `buildFold`.
   */
  private async resolveCoalesceDefault(
    scope: Scope,
    d: import("../../types").CoalesceDefault,
  ): Promise<{ ok: true; value: string; record?: RecordValue } | { ok: false; result: StepResult }> {
    if (d.kind === "data_lit") {
      const built = await this.buildLiteralValue(
        scope,
        d.value as Extract<Expr, { kind: "record_lit" | "array_lit" }>,
        undefined,
      );
      if (!built.ok) return { ok: false, result: built.result };
      return { ok: true, value: canonicalText(built.value), record: built.value };
    }
    if (d.kind === "name") {
      const rec = scope.records?.get(d.name) ?? scope.scalars?.get(d.name);
      if (rec !== undefined) return { ok: true, value: canonicalText(rec), record: rec };
    }
    // A number / boolean literal default (`?? 0`, `?? -1`, `?? true`) keeps its
    // JSON type; the compiler only accepts one where the result is a number / boolean.
    if (d.kind === "literal") {
      const scalar = literalScalar(d.raw);
      if (scalar !== undefined) return { ok: true, value: canonicalText(scalar), record: scalar };
    }
    const text = d.kind === "name" ? `\${${d.name}}` : literalText(d.raw);
    const ir = await this.interpolateWithCaptures(text, scope);
    if (!ir.ok) return { ok: false, result: ir.result };
    return { ok: true, value: ir.value };
  }

  /**
   * Run a `for` loop body over `elements`, binding the iterator per iteration in
   * its own block scope (a record / array element into `records`, a scalar / enum
   * as text). Returns the terminating body result (a failure or a `return`), with
   * earlier iterations' output prefixed, or a status-0 result carrying the loop's
   * accumulated output when every iteration completed. Shared by the plain and the
   * `?? default` (optional values) for-source paths.
   */
  private async runForBody(
    scope: Scope,
    step: Extract<StepDef, { type: "for_each" }>,
    elements: RecordValue[],
    io: StepIO | undefined,
  ): Promise<StepResult> {
    let out = "";
    let err = "";
    for (const element of elements) {
      const iterScope = this.bindIterVar(scope, step.iterVar, element);
      const bodyResult = await this.executeSteps(iterScope, step.body, io);
      if (bodyResult.status !== 0 || this.stepReturned(bodyResult)) {
        return { ...bodyResult, output: out + bodyResult.output, error: err + bodyResult.error };
      }
      out += bodyResult.output;
      err += bodyResult.error;
    }
    return { status: 0, output: out, error: err };
  }

  /**
   * Resolve a builtin `module.<field>` for the def whose file is `filePath`.
   * The value follows the file, not the process: `file` / `dir` come from the
   * absolute path already stored on the module graph (no `realpath`, no cwd,
   * no entry-file path), and `name` / `version` / `description` come from that
   * file's module-level `config` (resolved, `""` when unset). An unknown field
   * throws — the compiler rejects it, so this only fires if validation was
   * skipped, and it must fail rather than return an empty path.
   */
  private resolveModuleField(filePath: string, field: string | undefined): string {
    if (field === "file") return filePath;
    if (field === "dir") return dirname(filePath);
    if (field === "name" || field === "version" || field === "description") {
      const node = this.graph.modules.get(filePath);
      const meta = node ? resolveModuleMetadata(node.ast, this.env) : undefined;
      return meta?.module?.[field] ?? "";
    }
    throw new Error(`module has no field "${field ?? ""}"; valid fields: ${MODULE_FIELDS.join(", ")}`);
  }

  /**
   * A `${module.x}` resolver bound to a scope's file, passed to `interpolate`
   * so string / log / call-argument interpolation resolves `module` from the
   * running def's file without `interpolate` knowing about the graph.
   */
  private moduleFieldFor(scope: Scope): (field: string | undefined) => string {
    return (field) => this.resolveModuleField(scope.filePath, field);
  }

  /** Scan input for ${var} references and resolve any that are handles. */
  private async resolveHandlesInInput(scope: Scope, input: string): Promise<StepResult | null> {
    const re = /\$\{([a-zA-Z_][a-zA-Z0-9_]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      const varName = m[1];
      if (scope.handles?.has(varName)) {
        const r = await this.resolveHandleVar(scope, varName);
        if (r.status !== 0) return r;
      }
    }
    return null;
  }

  constructor(
    graph: RuntimeGraph,
    opts: {
      env?: NodeJS.ProcessEnv;
      cwd?: string;
      mockBodies?: Map<string, MockBodyDef>;
      /**
       * When true, the runtime's event emitter skips writing `__JAIPH_EVENT__`
       * lines to stderr (durable `run_summary.jsonl` writes are unaffected).
       * Used by in-process callers like the test runner that share stderr
       * with `node --test` reporter output.
       */
      suppressLiveEvents?: boolean;
      /**
       * Injectable backoff sleep. Tests pass a stub to record requested delays
       * and resolve immediately; production uses `defaultPromptSleep` which
       * races setTimeout against the runtime's AbortSignal.
       */
      sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
      /**
       * Override the prompt-retry delay schedule. When set, takes precedence
       * over `JAIPH_PROMPT_RETRY` / `JAIPH_PROMPT_RETRY_DELAYS`. Empty array
       * disables retries (1 attempt total). Used by tests to assert the full
       * sequence with zero real wall-clock wait.
       */
      promptRetryDelays?: readonly number[];
      /**
       * The `--env` grant VALUE map, supplied off-process (never on `env`). The
       * runner reads it from the grant file; `jaiph test` passes it directly.
       * Granted `use` keys (gated by `JAIPH_ENV_GRANT`) resolve from here.
       */
      grantValues?: Record<string, string>;
      /**
       * The per-run audit-chain HMAC key, supplied off-process (never on `env`,
       * so it stays off the leader's exec-time environment where a same-user
       * script child could read it). The runner reads it from the chain-key file
       * (chain-key-file.ts) and passes it here; it is folded into the emitter's
       * env for the keyed journal chain, never forwarded to any subprocess. When
       * absent, an in-process `JAIPH_CHAIN_KEY` (e.g. the audit-chain test) is
       * used, else the chain is keyless (self-consistent, unverifiable).
       */
      chainKey?: string;
    },
  ) {
    this.graph = graph;
    // Fresh mock queue per run: identical JAIPH_MOCK_RESPONSES_JSON across two
    // runs must not share one exhausted queue (see resetMockResponses).
    resetMockResponses();
    this.env = opts.env ?? process.env;
    // Granted `use` values come from this off-process map, never from `this.env`
    // (which no longer carries `--env` values or ungranted host keys).
    this.grantValues = opts.grantValues ?? {};
    this.envGrantKeys = parseEnvGrant(this.env);
    this.maxSteps = parseMaxSteps(this.env);
    this.cwd = opts.cwd ?? process.cwd();
    this.mockBodies = opts.mockBodies ?? new Map();
    this.sleep = opts.sleep ?? defaultPromptSleep;
    this.promptRetryDelaysOverride = opts.promptRetryDelays;
    this.runId = this.env.JAIPH_RUN_ID || randomUUID();
    const source = this.env.JAIPH_SOURCE_FILE ?? basename(graph.entryFile);
    const date = new Date();
    const datePart = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
    const timePart = `${String(date.getUTCHours()).padStart(2, "0")}-${String(date.getUTCMinutes()).padStart(2, "0")}-${String(date.getUTCSeconds()).padStart(2, "0")}`;
    const runsRoot = this.resolveRunsRoot();
    const dateDir = join(runsRoot, datePart);
    mkdirSync(dateDir, { recursive: true });
    this.runDir = join(dateDir, `${timePart}-${source}`);
    try {
      // Not recursive: an existing leaf directory must throw EEXIST here, not
      // succeed silently, so a same-second collision is detected below.
      mkdirSync(this.runDir, { recursive: false });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      // Two runs of the same source landed in the same UTC second — e.g.
      // concurrent `jaiph mcp`/`jaiph serve` calls hitting the same workflow
      // file. Reusing the colliding directory would let one run's
      // run_summary.jsonl / return_value.txt / step artifacts overwrite the
      // other's mid-flight, so disambiguate with this run's own id.
      const suffix = this.runId.replace(/-/g, "").slice(0, 8);
      this.runDir = join(dateDir, `${timePart}-${source}-${suffix}`);
      mkdirSync(this.runDir, { recursive: true });
    }
    const artifactsDir = join(this.runDir, "artifacts");
    mkdirSync(artifactsDir, { recursive: true });
    this.summaryFile = join(this.runDir, "run_summary.jsonl");
    writeFileSync(this.summaryFile, "");
    this.env.JAIPH_RUN_SUMMARY_FILE = this.summaryFile;
    this.env.JAIPH_RUN_ID = this.runId;
    this.env.JAIPH_RUN_DIR = this.runDir;
    this.env.JAIPH_ARTIFACTS_DIR = artifactsDir;
    // The audit-chain key arrives off-process (`opts.chainKey`) so it never sits
    // on the leader's exec-time env. Fall back to an in-process `JAIPH_CHAIN_KEY`
    // on `this.env` for in-process callers (the audit-chain test / `jaiph test`).
    const chainKey = opts.chainKey ?? this.env[CHAIN_KEY_ENV] ?? "";
    this.emitter = new RuntimeEventEmitter({
      runId: this.runId,
      runDir: this.runDir,
      // Credential redaction is name-based over env values. Grant values are off
      // `this.env` now, so fold them into the emitter's redaction view (trusted
      // kernel; not a subprocess env) or a granted credential would slip through
      // unredacted into the journal/event stream. The chain key is injected here
      // (not on `this.env`) so the emitter keys its HMAC chain without the key
      // ever riding on a process environment.
      env: { ...this.env, ...this.grantValues, [CHAIN_KEY_ENV]: chainKey },
      getFrameStack: () => this.getFrameStack(),
      getAsyncIndices: () => this.getAsyncIndices(),
      suppressLiveEvents: opts.suppressLiveEvents,
    });
    this.startHeartbeat();
  }

  /**
   * Signal cooperative cancellation. Aborts any in-flight prompt-retry sleep
   * so the retry loop exits without further `executePrompt` calls. Exposed
   * for in-process hosts and tests; the runner process itself terminates on
   * SIGINT/SIGTERM by Node default, which is sufficient for the CLI path.
   */
  abort(): void {
    this.abortController.abort();
  }

  isAborted(): boolean {
    return this.abortController.signal.aborted;
  }

  /**
   * Resolve and cache the prompt-retry delay schedule (constructor override
   * wins over env). On invalid env parse the error is cached and re-returned
   * so every prompt in the same run surfaces the same misconfiguration.
   */
  private getPromptRetryDelays(): { ok: true; delays: number[] } | { ok: false; error: string } {
    if (this.cachedPromptRetryError) {
      return { ok: false, error: this.cachedPromptRetryError.message };
    }
    if (this.cachedPromptRetryDelays !== undefined) {
      return { ok: true, delays: this.cachedPromptRetryDelays };
    }
    if (this.promptRetryDelaysOverride !== undefined) {
      this.cachedPromptRetryDelays = [...this.promptRetryDelaysOverride];
      return { ok: true, delays: this.cachedPromptRetryDelays };
    }
    try {
      this.cachedPromptRetryDelays = resolvePromptRetryDelays(this.env);
      return { ok: true, delays: this.cachedPromptRetryDelays };
    } catch (err) {
      this.cachedPromptRetryError = err instanceof Error ? err : new Error(String(err));
      return { ok: false, error: this.cachedPromptRetryError.message };
    }
  }

  getRunDir(): string {
    return this.runDir;
  }

  getSummaryFile(): string {
    return this.summaryFile;
  }

  private writeHeartbeat(): void {
    try {
      writeFileSync(join(this.runDir, "heartbeat"), String(Date.now()), "utf8");
    } catch {
      // best-effort; don't crash the runtime
    }
  }

  private startHeartbeat(): void {
    this.writeHeartbeat();
    this.heartbeatTimer = setInterval(() => this.writeHeartbeat(), 10_000);
    this.heartbeatTimer.unref();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  async runMain(args: string[]): Promise<number> {
    return this.runRoot("main", args);
  }

  /**
   * Run a workflow from the entry module as the root of a run (same contract
   * as `runMain`, with the entry symbol parameterized): emits
   * RUN_START/END and persists `return_value.txt`. Used by `jaiph run`
   * (`main`) and by `jaiph mcp` tool calls (any exposed workflow).
   */
  async runRoot(defName: string, args: string[]): Promise<number> {
    this.emitter.emitRun("RUN_START", defName);
    // RUN_END and the heartbeat stop MUST happen even if the def body throws.
    // A vanished process is not a handleable error: the durable contract is a
    // terminal RUN_END, so emit it in `finally` regardless of how the body exits.
    try {
      const constErr = await this.prepareModuleConsts();
      if (constErr !== undefined) {
        this.emitter.emitLog("LOGERR", constErr);
        return 1;
      }
      const rootScope = this.entryRootScope();
      const resolved = resolveDefRef(this.graph, this.graph.entryFile, {
        value: defName,
        loc: { line: 1, col: 1 },
      });
      if (!resolved) {
        process.stderr.write(
          defName === "main"
            ? "jaiph run requires `export def main` in the input file\n"
            : `jaiph run: unknown def '${defName}' in the input file\n`,
        );
        return 1;
      }
      // Bind CLI args to declared parameter names by position. A typed parameter
      // is parsed and checked from text before any step runs; a failure names the
      // parameter and runs no step.
      const bound = bindEntryArgs(rootScope, resolved.def, resolved.filePath, args, this.typeWorld());
      if (!bound.ok) {
        this.emitter.emitLog("LOGERR", bound.error);
        return 1;
      }
      const result = await this.executeDef(resolved.filePath, resolved.def.name, rootScope, args, false);
      // Persist the workflow's return value so the CLI can print it after the run tree.
      // Empty/undefined values are written as an empty file so the consumer can distinguish
      // "ran with no return" from "no run happened". When the return is an output
      // handle (`return <call>()`), copy its bytes at the OS level — the entry
      // def's return is streamed to the user, never slurped through V8 to print.
      if (result.status === 0 && (result.returnValue !== undefined || result.valueFile)) {
        const returnFile = join(this.runDir, "return_value.txt");
        try {
          if (result.returnValue !== undefined) {
            writeFileSync(returnFile, result.returnValue, "utf8");
          } else if (result.valueFile) {
            copyFileSync(result.valueFile, returnFile);
          }
        } catch {
          // Best-effort capture; the run succeeded regardless.
        }
      }
      return result.status;
    } finally {
      this.emitter.emitRun("RUN_END", defName);
      this.stopHeartbeat();
    }
  }

  /**
   * Run one def by ref outside a `run` tree (the `jaiph test` call path). Typed
   * `Arg[]` resolve against the test block's `bindings` like def-body call
   * arguments. `beforeFirstStep` marks an argument that failed to resolve or bind.
   */
  async runNamedDef(ref: string, args: string[] | Arg[], bindings?: TestBindings): Promise<TestCallResult> {
    // Stop the heartbeat in `finally` so a throwing def body (or an unknown ref)
    // never leaves the 10s interval timer running — matching `runRoot`.
    try {
      const constErr = await this.prepareModuleConsts();
      if (constErr !== undefined) return { status: 1, output: "", error: constErr, beforeFirstStep: true };
      const rootScope = this.entryRootScope();
      const resolved = resolveDefRef(this.graph, this.graph.entryFile, { value: ref, loc: { line: 1, col: 1 } });
      if (!resolved) return { status: 1, output: `Unknown def: ${ref}` };
      const argv = await this.resolveArgs(withTestBindings(rootScope, bindings), args);
      if (!Array.isArray(argv)) return { status: argv.status || 1, output: argv.output, error: argv.error, beforeFirstStep: true };
      // Bind args to declared parameter names by position; a typed parameter is
      // parsed and checked from text before any step runs.
      const bound = bindEntryArgs(rootScope, resolved.def, resolved.filePath, argv, this.typeWorld());
      if (!bound.ok) return { status: 1, output: "", error: bound.error, beforeFirstStep: true };
      const { status, output, error, returnValue, returnRecord } = await this.executeDef(resolved.filePath, resolved.def.name, rootScope, argv, false);
      return { status, output, error, returnValue, returnRecord };
    } finally {
      this.stopHeartbeat();
    }
  }

  /** A `jaiph test` field read: run the def-body `const` step over the test bindings; its value. */
  async evalTestConst(bindings: TestBindings, step: Extract<StepDef, { type: "const" }>): Promise<TestReadResult> {
    // Stop the constructor-started heartbeat, as `runNamedDef` does.
    try {
      const constErr = await this.prepareModuleConsts();
      if (constErr !== undefined) return { ok: false, error: constErr };
      const scope = withTestBindings(this.entryRootScope(), bindings);
      const r = await this.executeSteps(scope, [step]);
      if (r.status !== 0) return { ok: false, error: r.error || r.output, status: r.status };
      const record = scope.records?.get(step.name) ?? scope.scalars?.get(step.name);
      return { ok: true, text: record !== undefined ? canonicalText(record) : (scope.vars.get(step.name) ?? ""), record };
    } finally {
      this.stopHeartbeat();
    }
  }

  /** A root scope over the entry module: its consts and record consts, the scrubbed env. */
  private entryRootScope(): Scope {
    const [filePath, env] = [this.graph.entryFile, this.scrubKernelKeys({ ...this.env })];
    return { filePath, vars: this.newScopeVars(filePath, undefined, env), records: moduleConstRecords(this.moduleConsts, filePath), env };
  }

  private resolveRunsRoot(): string {
    const configured = this.env.JAIPH_RUNS_DIR;
    if (configured && configured.length > 0) {
      if (configured.startsWith("/")) return configured;
      return join(this.cwd, configured);
    }
    return join(this.cwd, ".jaiph", "runs");
  }

  private async executeDef(
    filePath: string,
    defName: string,
    scope: Scope,
    args: string[],
    inheritCallerMetadataScope: boolean,
    absentArgs?: Set<number>,
  ): Promise<StepResult> {
    const resolved = resolveDefRef(this.graph, filePath, {
      value: defName,
      loc: { line: 1, col: 1 },
    });
    if (!resolved) {
      return { status: 1, output: "", error: `Unknown def: ${defName}` };
    }
    const callerModulePath = resolvePath(scope.filePath);
    const calleeModulePath = resolvePath(resolved.filePath);
    const crossModuleNested = callerModulePath !== calleeModulePath;
    return this.executeManagedStep("def", `${defName}`, args, async (io) => {
      const metadataVars = this.newScopeVars(resolved.filePath, scope.vars, scope.env);
      // Bind parameters by position, carrying optional-value absence rather than ""
      // (optional values, rule 7). A parameter is absent when its arg is omitted (a
      // trailing argument left off), when a nested call resolved an optional source to
      // absent (`absentArgs`), or when the MCP / serve argv builder marked a
      // non-trailing optional hole with {@link ABSENT_ARG}. An explicit `""` is a
      // present empty string, never absent (rule 5). The {@link ABSENT_ARG} marker is
      // honoured only on the entry path (`!inheritCallerMetadataScope`); a nested call
      // carries absence out of band via `absentArgs`, so a nested argument whose text
      // equals the marker is data, not an omission (it cannot forge an absent argument).
      const absentParams = new Set<string>();
      const defaults = resolved.def.paramDefaults;
      // The callee module's record consts, minus any a parameter shadows.
      const calleeRecords = moduleConstRecords(this.moduleConsts, resolved.filePath, resolved.def.params);
      for (let i = 0; i < resolved.def.params.length; i += 1) {
        const name = resolved.def.params[i]!;
        const absent = i >= args.length || absentArgs?.has(i) || (!inheritCallerMetadataScope && args[i] === ABSENT_ARG);
        if (!absent) {
          metadataVars.set(name, args[i]!);
          continue;
        }
        // An absent argument to a defaulted parameter (`name: T = default`) binds the
        // default instead of leaving the parameter absent, so absence never reaches
        // the body (parameter defaults, rule 4/7). The default resolves against the
        // module consts already in `metadataVars`.
        const d = defaults?.[name];
        if (d !== undefined) {
          const resolvedDefault = await this.resolveCoalesceDefault(
            { filePath: resolved.filePath, vars: metadataVars, env: scope.env, records: calleeRecords },
            d,
          );
          if (!resolvedDefault.ok) return resolvedDefault.result;
          metadataVars.set(name, resolvedDefault.value);
          continue;
        }
        metadataVars.delete(name);
        absentParams.add(name);
      }
      // Root entry (`runMain`, inheritCallerMetadataScope=false): apply entry module + workflow metadata.
      // Nested cross-module `run`: layer callee module + workflow metadata on top of the caller's
      // effective env (same mechanics as root entry, respecting `${NAME}_LOCKED`).  A module's
      // config describes how that module's workflows run, regardless of who called them.
      // Same-module nested `run`: apply only the callee def-level metadata (workflow boundaries
      // still apply within one module; module config is already in the caller's effective env).
      // Root call (`!inheritCallerMetadataScope`): the user explicitly invoked this workflow
      // (via `jaiph run` or the test runner `run w.wf()`), so its module config is trusted.
      // Nested cross-module calls: only the entry module is trusted for execution-binary keys.
      const fromEntryModule = !inheritCallerMetadataScope
        || calleeModulePath === resolvePath(this.graph.entryFile);
      // Same-module nested `run` layers only the callee def metadata(module config is already
      // in the caller's effective env); root entry and cross-module `run` both also apply the callee
      // module's metadata.
      const moduleMeta =
        inheritCallerMetadataScope && !crossModuleNested
          ? undefined
          : this.graph.modules.get(resolved.filePath)?.ast.metadata;
      const childScope: Scope = {
        filePath: resolved.filePath,
        vars: metadataVars,
        handles: cloneHandles(scope),
        records: calleeRecords,
        env: scope.env,
        declaredParamNames: resolved.def.params,
        ...(absentParams.size > 0 ? { absent: absentParams } : {}),
      };
      // Typed parameters arrive as canonical-JSON argv; re-materialize them as
      // records so `r.field` reads the record inside the callee (an absent parameter
      // carries no text and is skipped). Done before the config layering so a
      // def-level `config` reads `${p.a.b}` off the parameter's record.
      materializeTypedParams(childScope, resolved.def, resolved.filePath, this.typeWorld());
      let workflowEnv: NodeJS.ProcessEnv;
      try {
        workflowEnv = applyMetadataScope(
          scope.env,
          moduleMeta,
          resolved.def.metadata,
          metadataVars,
          fromEntryModule,
          this.configRefReader(childScope),
        );
      } catch (err) {
        return { status: 1, output: "", error: errText(err) };
      }
      childScope.env = this.scrubKernelKeys(workflowEnv);
      const ctx: WorkflowContext = {
        defName,
        routes: new Map(),
        queue: [],
        defMeta: resolved.def.metadata,
      };
      // Build route map from channel-level route declarations in the module.
      // Only register on the entry workflow (not nested calls) so that sends from
      // nested workflows bubble up to the orchestrator for dispatch, preserving
      // the expected progress tree nesting.
      if (!inheritCallerMetadataScope) {
        const moduleAst = this.graph.modules.get(resolved.filePath)?.ast;
        if (moduleAst) {
          for (const ch of moduleAst.channels) {
            if (ch.routes && ch.routes.length > 0) {
              ctx.routes.set(ch.name, ch.routes.map((r) => r.value));
            }
          }
        }
      }
      const defCtxStack = this.getDefCtxStack();
      defCtxStack.push(ctx);
      try {
        const out = await this.executeSteps(childScope, resolved.def.steps, io);
        if (out.status !== 0) return out;
        const drained = await this.drainWorkflowQueue(childScope, ctx);
        if (drained.status !== 0) return drained;
        return this.widenUntypedReturn(resolved.def, checkDefReturn(this.typeWorld(), resolved.def, resolved.filePath, out));
      } finally {
        defCtxStack.pop();
      }
    }, resolved.def.params);
  }

  /**
   * Execute a nested (def-local) `def`. It is interpreted in-process and closes
   * over the enclosing def lexically: the child scope starts from the snapshot
   * taken at its declaration line (`closures`; call-site bindings never reach
   * it), then binds its own parameters on top. It does not inherit a parent `use` (defs
   * have none) and does not push a new channel/route context — a nested def is
   * part of the enclosing def, not a separate module workflow.
   */
  private async executeLocalDef(callerScope: Scope, def: Def, args: string[], absentArgs?: Set<number>): Promise<StepResult> {
    const declScope = callerScope.closures?.get(def.name) ?? callerScope;
    return this.executeManagedStep("def", def.name, args, async (io) => {
      const childVars = new Map(declScope.vars);
      // Bind parameters by position; an absent arg or a trailing omitted optional
      // binds the parameter as absent, overriding any inherited same-named binding
      // (optional values, rule 7). A nested def carries absence out of band via
      // `absentArgs`, so an argument whose text equals {@link ABSENT_ARG} is data,
      // not an omission (the marker is honoured only on the host entry path).
      const absentParams = new Set<string>();
      const defaults = def.paramDefaults;
      for (let i = 0; i < def.params.length; i += 1) {
        const name = def.params[i]!;
        if (!(i >= args.length || absentArgs?.has(i))) {
          childVars.set(name, args[i]!);
          continue;
        }
        // An absent argument to a defaulted parameter binds the default (parameter
        // defaults, rule 4/7); the default resolves against the enclosing scope the
        // nested def closes over.
        const d = defaults?.[name];
        if (d !== undefined) {
          const resolvedDefault = await this.resolveCoalesceDefault(
            { filePath: declScope.filePath, vars: childVars, env: declScope.env, records: declScope.records },
            d,
          );
          if (!resolvedDefault.ok) return resolvedDefault.result;
          childVars.set(name, resolvedDefault.value);
          continue;
        }
        childVars.delete(name);
        absentParams.add(name);
      }
      // The enclosing typed values and absences, minus this def's own (re-bound) parameters.
      const closed = typedWithout(declScope, def.params);
      for (const n of absentParams) (closed.absent ??= new Set()).add(n);
      const childScope: Scope = {
        filePath: declScope.filePath,
        vars: childVars,
        handles: cloneHandles(declScope),
        ...closed,
        env: declScope.env,
        declaredParamNames: def.params,
        locals: declScope.locals ? new Map(declScope.locals) : new Map(),
        closures: declScope.closures ? new Map(declScope.closures) : undefined,
      };
      materializeTypedParams(childScope, def, declScope.filePath, this.typeWorld());
      const out = await this.executeSteps(childScope, def.steps, io);
      return this.widenUntypedReturn(def, checkDefReturn(this.typeWorld(), def, declScope.filePath, out));
    }, def.params);
  }

  private mergeStepResult(accOut: string, accErr: string, r: StepResult): StepResult {
    return {
      status: r.status,
      output: accOut + (r.output ?? ""),
      error: accErr + (r.error ?? ""),
      returnValue: r.returnValue,
      // Propagate a `return <call>()` output handle up through the def body so
      // the caller can stream it (`valueFile`) instead of slurping.
      ...(r.valueFile ? { valueFile: r.valueFile } : {}),
      // Propagate a typed def's returned record (`return r` / `return { … }` /
      // `return typed()`), including one carried out of a `catch` / `recover`
      // return, so a caller binds it into `records`. An untyped def's result is
      // stripped back to a string in `executeDef` / `executeLocalDef`.
      ...(r.returnRecord !== undefined ? { returnRecord: r.returnRecord } : {}),
      // Propagate a `: T?` def's absent return (optional values) so the caller
      // binds the capture as absent.
      ...(r.returnAbsent ? { returnAbsent: true } : {}),
    };
  }

  /**
   * Interpolate `${var}` refs and inline `${ref(args)}`
   * captures: each capture is executed and replaced with its output, then regular
   * `${var}` interpolation runs. Returns { ok: true, value } or { ok: false, result }.
   *
   * Captures are located with the shared `scanInlineCaptures` scanner (the same
   * one the compiler validator uses), so both agree on what is a capture and how
   * its call parses. A validated program never carries an unparseable capture; a
   * stray one (`ref === null`) is left in the surrounding text and interpolated,
   * never executed.
   */
  private async interpolateWithCaptures(
    input: string,
    scope: Scope,
  ): Promise<{ ok: true; value: string } | { ok: false; result: StepResult }> {
    // Resolve any handle-valued vars referenced in the input before interpolating.
    const handleErr = await this.resolveHandlesInInput(scope, input);
    if (handleErr) return { ok: false, result: handleErr };
    // Interpolate only the literal text between captures. A capture's output is
    // data: it is appended as-is and never scanned for `${…}`, so output that
    // happens to contain `${secret}` cannot read Jaiph variables or the env.
    const fill = (text: string): string =>
      interpolate(text, scope.vars, scope.env, undefined, this.moduleFieldFor(scope), recordPathResolver(scope), scope.declaredParamNames);
    // Spans resolved as data (not re-scanned): inline `${ref(args)}` captures and
    // `${path ?? default}` coalesces (optional values). They never overlap — a
    // capture has `()`, a coalesce has `??`. Resolved left to right.
    type Span = { index: number; length: number; run(): Promise<{ ok: true; text: string } | { ok: false; result: StepResult }> };
    const spans: Span[] = [];
    for (const cap of scanInlineCaptures(input)) {
      if (cap.ref === null) continue;
      spans.push({
        index: cap.index,
        length: cap.length,
        run: async () => {
          // An inline capture's arguments are raw text, not scope references.
          const capArgs: Arg[] = (cap.args ?? []).map((a) => (a.kind === "var" ? { kind: "literal", raw: a.name } : a));
          const r = await this.executeRunRef(scope, cap.ref!, capArgs);
          return r.status !== 0 ? { ok: false, result: r } : { ok: true, text: forceValue(r) };
        },
      });
    }
    for (const m of input.matchAll(STRING_COALESCE_RE)) {
      const whole = m[0];
      spans.push({
        index: m.index!,
        length: whole.length,
        run: async () => ({ ok: true, text: this.resolveStringCoalesce(m, scope, fill) }),
      });
    }
    // `${[ … ].join(";")}` comprehension interpolations: evaluate the comprehension,
    // then join / count / JSON-stringify its elements. The element is data (a field
    // path on the loop variable), so this runs synchronously off the records in scope.
    for (const c of scanStringComprehensions(input)) {
      spans.push({
        index: c.index,
        length: c.length,
        run: () => this.resolveStringComprehension(scope, c.inner),
      });
    }
    if (spans.length === 0) {
      return { ok: true, value: fill(input) };
    }
    spans.sort((a, b) => a.index - b.index);
    let result = "";
    let lastIndex = 0;
    for (const span of spans) {
      result += fill(input.slice(lastIndex, span.index));
      const r = await span.run();
      if (!r.ok) return { ok: false, result: r.result };
      result += r.text;
      lastIndex = span.index + span.length;
    }
    result += fill(input.slice(lastIndex));
    return { ok: true, value: result };
  }

  /**
   * Resolve a `${[ … ].join(";")}` / `${[ … ].length}` / `${[ … ]}` comprehension
   * interpolation to its text: build the comprehension, then join its elements with
   * the separator (a literal or a bound name), count them, or print canonical JSON.
   */
  private async resolveStringComprehension(
    scope: Scope,
    inner: string,
  ): Promise<{ ok: true; text: string } | { ok: false; result: StepResult }> {
    let parsed: ReturnType<typeof parseStringComprehension>;
    try {
      parsed = parseStringComprehension(inner, scope.filePath);
    } catch (err) {
      return { ok: false, result: { status: 1, output: "", error: errText(err) } };
    }
    const r = await this.evaluateExpr(scope, parsed.expr, undefined, undefined);
    if (!r.ok) return { ok: false, result: r.result };
    const arr = Array.isArray(r.record) ? r.record : [];
    const suffix = parsed.suffix;
    if (suffix.kind === "length") return { ok: true, text: String(arr.length) };
    if (suffix.kind === "join") {
      const sep = suffix.sepIsName ? (scope.vars.get(suffix.sep) ?? scope.env?.[suffix.sep] ?? "") : suffix.sep;
      return { ok: true, text: arr.map((e) => canonicalText(e)).join(sep) };
    }
    return { ok: true, text: r.value };
  }

  /** Resolve a `${path ?? default}` match to its text (optional values). */
  private resolveStringCoalesce(m: RegExpMatchArray, scope: Scope, fill: (text: string) => string): string {
    const path = m[1]!;
    const strInner = m[2];
    const [lit, name] = [m[3], m[4]];
    const present = (p: { present: false } | { present: true; record?: RecordValue; text?: string }): string =>
      p.present ? (p.record !== undefined ? canonicalText(p.record) : (p.text ?? "")) : "";
    const srcPresence = this.readOptionalSource(scope, path);
    if (srcPresence.present) return present(srcPresence);
    if (strInner !== undefined) return fill(strInner.replace(/\\"/g, '"'));
    if (lit !== undefined) return coalesceLiteralText(lit);
    return present(this.readOptionalSource(scope, name!));
  }

  private async evaluateMatch(
    scope: Scope,
    expr: MatchExprDef,
  ): Promise<{ ok: true; value: string; record?: RecordValue } | { ok: false; result: StepResult }> {
    // `match subject ?? default { … }`: the coalesced definite value is matched.
    const resolved = expr.coalesce
      ? await this.resolveCoalesce(scope, expr.coalesce).then((r) =>
          r.ok ? { ok: true as const, value: r.value } : { ok: false as const, result: r.result })
      : await this.resolveSubjectValue(scope, expr.subject);
    if (!resolved.ok) return { ok: false, result: resolved.result };
    const subject = resolved.value;
    for (const arm of expr.arms) {
      if (!patternMatches(arm.pattern, subject)) continue;
      const body = arm.body;

      // fail "message" — abort with failure.
      if (body.kind === "fail") {
        const msgIr = await this.interpolateWithCaptures(literalText(body.message), scope);
        if (!msgIr.ok) return msgIr;
        return { ok: false, result: { status: 1, output: "", error: msgIr.value } };
      }

      // ref(args) — execute script/workflow and capture return value. The call's
      // typed `Arg[]` flow straight to the runtime (same as a `run` step), so an
      // arm body `foo("", x)` passes two arguments.
      if (body.kind === "call") {
        const result = await this.executeRunRef(scope, body.callee.value, body.args);
        if (result.status !== 0) return { ok: false, result };
        // A typed arm carries its record, so the match value is that record.
        return { ok: true, value: forceValue(result), record: result.returnRecord };
      }

      // Bare in-scope identifier (e.g. `=> name_arg`) — sugar for `=> "${name_arg}"`.
      // Validator already ensures the identifier is in scope; runtime mirrors `return val`.
      if (body.kind === "var") {
        const name = body.name;
        // A bare-ident arm body returns that binding's value. An unresolved
        // async handle returns its opaque token (the handle id, held out of
        // band in `handles`) — matching how the value was stored before
        // handles moved out of `vars`.
        const rec = scope.records?.get(name) ?? scope.scalars?.get(name);
        if (rec !== undefined) return { ok: true, value: canonicalText(rec), record: rec };
        if (scope.vars.has(name) || scope.handles?.has(name) || scope.env?.[name] !== undefined) {
          return { ok: true, value: scope.vars.get(name) ?? scope.handles?.get(name) ?? scope.env?.[name] ?? "" };
        }
        const varIr = await this.interpolateWithCaptures(literalText(name), scope);
        if (!varIr.ok) return varIr;
        return { ok: true, value: varIr.value };
      }

      // Default: string literal / `${…}` / dotted field expression. A `"""`
      // block carries its undedented source; canonicalize it to the view the
      // validator inspected before interpolating.
      // An unquoted dotted field (`=> r.meta`) is the field's value, read like `"${r.meta}"`.
      const text = body.tripleQuoted ? literalText(canonicalizeTripleQuotedString(body.raw)) : /^["$]/.test(body.raw) ? literalText(body.raw) : `\${${body.raw}}`;
      const bodyIr = await this.interpolateWithCaptures(text, scope);
      if (!bodyIr.ok) return bodyIr;
      // `=> r.meta` / `=> "${r}"`: a whole record path carries its record (or typed scalar).
      return { ok: true, value: bodyIr.value, record: this.recordForWholeInterp(scope, text) };
    }
    // Should not reach here if validation ensures a wildcard arm exists.
    return { ok: false, result: { status: 1, output: "", error: "match: no arm matched" } };
  }

  /**
   * Evaluate an `Expr` to its string value, executing any managed call
   * (call/inline_script/match/prompt) and returning its captured
   * result. Used by `const` / `return` / `send` / `say` step handlers so they
   * don't each duplicate the dispatch table.
   *
   * `promptCaptureName` lets callers route prompt-side effects (e.g. schema
   * field exports) into a scope binding; pass `undefined` for non-capture
   * positions.
   */
  /**
   * Build a record / array literal value. Field-by-field construction, force
   * sites, and path-prefixed failures live in `build-literal.ts`; this binds the
   * two runtime callbacks it needs (interpolation and producing-value evaluation).
   */
  /** The callbacks the record / array literal and comprehension builders run against. */
  private literalBuildHost(filePath: string): LiteralBuildHost<Scope> {
    return {
      interpolate: (s, text) => this.interpolateWithCaptures(text, s),
      forceHandle: (s, name) => this.resolveHandlesInInput(s, `\${${name}}`),
      evaluate: (s, e, captureName, stepIo) => this.evaluateExpr(s, e, captureName, stepIo as StepIO | undefined),
      // Start an `async` field / element in its own branch — a sibling child step of
      // the enclosing def, labelled `fieldPath` — and return its settling promise;
      // the builder joins it rather than binding a handle. The actual work waits for
      // an `async` slot so a fan-out honours `run.max_async`.
      startAsync: (s, e, fieldPath, stepIo) => {
        this.literalAsyncIndex += 1;
        return this.runInAsyncBranch(this.literalAsyncIndex, () =>
          this.stepLabelOverride.run(fieldPath, () =>
            this.withAsyncSlot(filePath, () => this.runAsyncProducer(s, e, stepIo as StepIO | undefined)),
          ),
        );
      },
    };
  }

  private buildLiteralValue(
    scope: Scope,
    expr: Extract<Expr, { kind: "record_lit" | "array_lit" }>,
    io: StepIO | undefined,
    path = "",
  ): Promise<BuildResult> {
    return buildLiteralValue(this.literalBuildHost(scope.filePath), scope, expr, io, path);
  }

  /**
   * Resolve a `for` / comprehension array source to its elements: a `?? default`
   * coalesce, a dotted field reference, a record / array binding, or a typed
   * `Handle<[T]>`. A non-array source fails (defensive — the validator proves the
   * source is statically `[T]`; this only fires on an unchecked `--raw` run).
   */
  private async resolveArraySource(
    scope: Scope,
    sourceVar: string,
    coalesce: Coalesce | undefined,
  ): Promise<{ ok: true; elements: RecordValue[] } | { ok: false; result: StepResult }> {
    if (coalesce) {
      // `?? <default>`: the stored array when present, else the default. A
      // present-empty `[]` iterates zero times without the default.
      const cr = await this.resolveCoalesce(scope, coalesce);
      if (!cr.ok) return { ok: false, result: cr.result };
      return { ok: true, elements: Array.isArray(cr.record) ? cr.record : [] };
    }
    const { base, hops } = this.pathHops(scope, sourceVar);
    const handleId = hops.length === 0 ? scope.handles?.get(base) : undefined;
    const arraySource =
      hops.length > 0 ||
      scope.records?.has(base) === true ||
      (handleId !== undefined &&
        asyncHandleYieldsRecord(this.graph, this.typeWorld(), scope.filePath, scope.locals, this.handles.refOf(handleId)));
    if (!arraySource) {
      return { ok: false, result: { status: 1, output: "", error: `for iterates arrays only; "${sourceVar}" is not an array` } };
    }
    if (scope.handles?.has(base)) {
      // Force a typed `Handle<[T]>` so its array can be read; a record source is bound already.
      const hr = await this.resolveHandleVar(scope, base);
      if (hr.status !== 0) return { ok: false, result: hr };
    }
    const value = readRecordValue(scope, base, hops);
    return { ok: true, elements: Array.isArray(value) ? value : [] };
  }

  /** Bind one loop-iteration variable typed (a record element as a record, a number / boolean typed, a string as text). */
  private bindIterVar(scope: Scope, iterVar: string, element: RecordValue): Scope {
    const iterScope = blockChildScope(scope);
    bindValue(iterScope, iterVar, element);
    return iterScope;
  }

  /** Run one `async` producer (a `call` / `prompt`) for a literal field or comprehension element. */
  private async runAsyncProducer(
    scope: Scope,
    expr: Extract<Expr, { kind: "call" | "prompt" }>,
    io: StepIO | undefined,
  ): Promise<ProducerResult> {
    if (expr.kind === "call") {
      const r = await this.executeRunRef(scope, expr.callee.value, expr.args);
      if (r.status !== 0) return { ok: false, result: r, output: "" };
      return { ok: true, value: forceValue(r), output: "", record: r.returnRecord };
    }
    // `async prompt …`: evaluate in an isolated child scope so a temp capture never
    // collides with a sibling branch, then read its typed record back.
    const branch = blockChildScope(scope);
    const r = await this.evaluateExpr(branch, { ...expr, async: false }, RECLIT_FIELD_CAPTURE, io);
    if (!r.ok) return { ok: false, result: r.result, output: r.output };
    return { ok: true, value: r.value, output: r.output, record: branch.records?.get(RECLIT_FIELD_CAPTURE) };
  }

  /** `runIndexGroup` ({@link ./run-index-group}) bound to this run's emitter and the
   *  current (ALS-aware) frame stack, so a fold round / comprehension element node's
   *  children nest under it. */
  private indexGroup<T>(groupKind: "fold" | "comprehension", index: number, outcome: (r: T) => IndexGroupOutcome, run: () => Promise<T>): Promise<T> {
    return runIndexGroup({ emitter: this.emitter, frameStack: this.getFrameStack(), runId: this.runId }, groupKind, index, outcome, run);
  }

  /** Start one `async` comprehension element in its own branch and `[index]` node,
   *  gated by an async slot so a fan-out honours `run.max_async`; the child call /
   *  prompt keeps its real name as the node's only child. */
  private startComprehensionElementAsync(
    scope: Scope,
    element: Extract<Expr, { kind: "call" | "prompt" }>,
    index: number,
    io: StepIO | undefined,
    callFilter: Condition | undefined,
  ): Promise<FieldResult> {
    this.literalAsyncIndex += 1;
    return this.runInAsyncBranch(this.literalAsyncIndex, () =>
      this.withAsyncSlot(scope.filePath, () =>
        this.indexGroup("comprehension", index, comprehensionElementOutcome, () =>
          whenFilterHolds(callFilter, this.conditionHost(scope), () =>
            this.runAsyncProducer(scope, element, io).then((r) =>
              r.ok ? { ok: true as const, value: r.record !== undefined ? r.record : r.value, output: r.output } : r,
            ),
          ),
        ),
      ),
    );
  }

  /** A condition's run-time host over `scope`: subjects read from it, calls run as steps in it. */
  private conditionHost(scope: Scope): CondHost {
    return {
      subject: (c) => (c.coalesce ? this.resolveCoalesce(scope, c.coalesce) : this.resolveSubjectValue(scope, c.subject)),
      ref: (path) => this.resolveSubjectValue(scope, path),
      call: async (call) => {
        const r = await this.executeRunRef(scope, call.callee.value, call.args);
        return r.status !== 0 ? { ok: false, result: r } : { ok: true, value: forceValue(r), absent: r.returnAbsent === true };
      },
      coalesceDefault: (d) => this.resolveCoalesceDefault(scope, d),
    };
  }

  /**
   * Build a list comprehension value: map `source` through `element` with the loop
   * variable bound, keeping the `filter`-passing elements in input order. Each kept
   * element is its own run-tree node `[i]` whose only child is the element's call /
   * prompt (keeping its real name). A plain element runs sequentially (in order); an
   * `async` element starts in input order and all branches join before the array is
   * assembled (no cancellation). The first failing element in INPUT order wins.
   */
  private async buildComprehension(
    scope: Scope,
    expr: Extract<Expr, { kind: "comprehension" }>,
    io: StepIO | undefined,
  ): Promise<{ ok: true; value: RecordValue[]; output: string } | { ok: false; result: StepResult; output: string }> {
    const src = await this.resolveArraySource(scope, expr.sourceVar, expr.coalesce);
    if (!src.ok) return { ok: false, result: src.result, output: "" };
    const host = this.literalBuildHost(scope.filePath);
    const isAsync = (expr.element.kind === "call" || expr.element.kind === "prompt") && expr.element.async === true;
    // Each kept element settles to a FieldResult (reusing the record-literal field
    // builder). An async element starts in its own branch (input order) and the join
    // below awaits every branch; a plain element runs now, labelled `[i]`.
    const pending: Promise<FieldResult>[] = [];
    let syncFail: StepResult | undefined;
    // A filter that calls a def / script runs inside each element's `[i]` node (its
    // calls are that node's children); any other filter is evaluated before the
    // element starts, so a filtered-out element runs no step and has no node.
    const callFilter = expr.filter && conditionHasCall(expr.filter) ? expr.filter : undefined;
    for (let i = 0; i < src.elements.length && !syncFail; i += 1) {
      const iterScope = this.bindIterVar(scope, expr.iterVar, src.elements[i]!);
      if (expr.filter && !callFilter) {
        const keep = await evalCondition(expr.filter, this.conditionHost(iterScope));
        if (!keep.ok) return { ok: false, result: keep.result, output: "" };
        if (!keep.met) continue;
      }
      const label = `[${i}]`;
      if (isAsync) {
        pending.push(this.startComprehensionElementAsync(iterScope, expr.element as Extract<Expr, { kind: "call" | "prompt" }>, i, io, callFilter));
      } else {
        // The element runs as the sole child of its `[i]` node, keeping its real name.
        const fr = await this.indexGroup("comprehension", i, comprehensionElementOutcome, () =>
          whenFilterHolds(callFilter, this.conditionHost(iterScope), () => buildFieldValue(host, iterScope, expr.element, io, label)),
        );
        pending.push(Promise.resolve(fr));
        if (!fr.ok) syncFail = fr.result; // a sequential failure stops later elements.
      }
    }
    // Join every started element in input order; the first failure by index wins.
    let output = "";
    const results: FieldResult[] = [];
    for (const p of pending) {
      const fr = await p;
      results.push(fr);
      output += fr.output;
    }
    for (const fr of results) {
      if (!fr.ok) return { ok: false, result: fr.result, output };
    }
    if (syncFail) return { ok: false, result: syncFail, output };
    // An array cannot hold an absent value (validator-enforced); skip defensively.
    const value = results.filter((fr): fr is Extract<FieldResult, { value: RecordValue }> => fr.ok && !("absent" in fr && fr.absent)).map((fr) => fr.value);
    return { ok: true, value, output };
  }

  /**
   * Run a postfix `fold` over an array, carrying the accumulator from one round to
   * the next. Each round runs the body in a fresh child scope binding `acc` (the
   * previous round's `return`, or `INIT` first) and `x` (the element); the body's
   * `return` is the next accumulator. Rounds run strictly sequentially, each its own
   * run-tree node labelled `[i]` with the body's steps as children (keeping their
   * names); the first failing round fails the fold (later rounds do not run). An
   * empty source yields `INIT`.
   */
  private async buildFold(
    scope: Scope,
    expr: Extract<Expr, { kind: "fold" }>,
    io: StepIO | undefined,
  ): Promise<{ ok: true; value: string; output: string; record?: RecordValue } | { ok: false; result: StepResult; output: string }> {
    const src = await this.resolveArraySource(scope, expr.sourceVar, expr.coalesce);
    if (!src.ok) return { ok: false, result: src.result, output: "" };
    const init = await this.resolveCoalesceDefault(scope, expr.init);
    if (!init.ok) return { ok: false, result: init.result, output: "" };
    let accText = init.value;
    let accRecord = init.record;
    let output = "";
    for (let i = 0; i < src.elements.length; i += 1) {
      const roundScope = blockChildScope(scope);
      this.bindCapture(roundScope, expr.accName, accRecord, accText);
      bindValue(roundScope, expr.elemName, src.elements[i]!);
      // The round is its own `[i]` node; its body steps run as children, keeping their names.
      const r = await this.indexGroup("fold", i, foldRoundOutcome, () => this.executeSteps(roundScope, expr.body, io));
      output += r.output;
      if (r.status !== 0) return { ok: false, result: r, output };
      // The body's `return` is the next accumulator (validator: every path returns).
      accText = r.returnValue ?? "";
      accRecord = r.returnRecord;
    }
    return { ok: true, value: accText, output, ...(accRecord !== undefined ? { record: accRecord } : {}) };
  }

  private async evaluateExpr(
    scope: Scope,
    expr: Expr,
    promptCaptureName: string | undefined,
    io: StepIO | undefined,
  ): Promise<
    | { ok: true; value: string; output: string; record?: RecordValue; absent?: boolean }
    | { ok: false; result: StepResult; output: string }
  > {
    if (expr.kind === "literal") {
      const ir = await this.interpolateWithCaptures(literalText(expr.raw), scope);
      if (!ir.ok) return { ok: false, result: ir.result, output: "" };
      return { ok: true, value: ir.value, output: "" };
    }
    if (expr.kind === "call") {
      const r = await this.executeRunRef(scope, expr.callee.value, expr.args);
      if (r.status !== 0) return { ok: false, result: r, output: "" };
      // A typed script call carries a checked record; the const handler binds it
      // into `records`. An untyped call yields its stdout as a string. A `: T?` def
      // that returned absent carries `absent` so the capture binds as absent.
      return { ok: true, value: forceValue(r), output: "", record: r.returnRecord, absent: r.returnAbsent };
    }
    if (expr.kind === "inline_script") {
      const shebang = shebangForLang(expr.lang);
      const r = await this.executeInlineScript(scope, expr.body, shebang, expr.args);
      if (r.status !== 0) return { ok: false, result: r, output: "" };
      return { ok: true, value: forceValue(r), output: "" };
    }
    if (expr.kind === "match") {
      const mr = await this.evaluateMatch(scope, expr.match);
      if (!mr.ok) return { ok: false, result: mr.result, output: "" };
      return { ok: true, value: mr.value, output: "", record: mr.record };
    }
    if (expr.kind === "record_lit" || expr.kind === "array_lit") {
      const built = await this.buildLiteralValue(scope, expr, io);
      if (!built.ok) return { ok: false, result: built.result, output: built.output };
      return { ok: true, value: canonicalText(built.value), output: built.output, record: built.value };
    }
    if (expr.kind === "coalesce") {
      const r = await this.resolveCoalesce(scope, expr.coalesce);
      if (!r.ok) return { ok: false, result: r.result, output: "" };
      return { ok: true, value: r.value, output: "", record: r.record };
    }
    if (expr.kind === "comprehension") {
      const built = await this.buildComprehension(scope, expr, io);
      if (!built.ok) return { ok: false, result: built.result, output: built.output };
      return { ok: true, value: canonicalText(built.value), output: built.output, record: built.value };
    }
    if (expr.kind === "fold") {
      const built = await this.buildFold(scope, expr, io);
      if (!built.ok) return { ok: false, result: built.result, output: built.output };
      return { ok: true, value: built.value, output: built.output, record: built.record };
    }
    if (expr.kind === "prompt") {
      const inv = await this.resolvePromptInvocation(scope, expr);
      if (!inv.ok) return { ok: false, result: inv.result, output: "" };
      if (inv.returns !== undefined && !promptCaptureName) {
        return {
          ok: false,
          result: { status: 1, output: "", error: 'prompt with "returns" schema must capture to a variable' },
          output: "",
        };
      }
      const r = await this.runPromptStep(inv.promptScope, inv.raw, inv.returns, promptCaptureName, io, inv.useEnv);
      if (!r.ok) return { ok: false, result: r.result, output: r.output };
      // `runPromptStep` writes the capture into its prompt scope; for a named
      // prompt that is the def-site child scope, so copy the binding back.
      if (promptCaptureName && inv.promptScope !== scope) {
        this.copyCaptureAcross(inv.promptScope, scope, promptCaptureName);
      }
      // For captured prompts the value is now in scope; non-capture prompts
      // (no binding) yield empty string.
      const value = promptCaptureName ? (scope.vars.get(promptCaptureName) ?? "") : "";
      return { ok: true, value, output: r.output };
    }
    // shell / bare_ref should never reach the runtime — validator rejects them
    // outside their narrow send-RHS lane (and shell-as-send is rejected too).
    return {
      ok: false,
      result: { status: 1, output: "", error: `unsupported expression kind in runtime: ${expr.kind}` },
      output: "",
    };
  }

  private async executeSteps(scope: Scope, steps: StepDef[], io?: StepIO): Promise<StepResult> {
    let accOut = "";
    let accErr = "";
    let returnValue: string | undefined;
    let returnRecord: RecordValue | undefined;
    /** Handle IDs created by `run async` in this scope (for implicit join at exit). */
    const localHandleIds: string[] = [];
    let asyncCounter = 0;
    for (const step of steps) {
      if (step.type === "trivia") continue;
      if (step.type === "local_decl") {
        // Sequential local binding: visible to later steps in this def body.
        declareLocal(scope, step.decl);
        continue;
      }
      // Max-step circuit breaker: count every executed step across the whole run
      // (loop iterations and nested/recursive calls share this counter). Once the
      // cap is exceeded, abort so a runaway workflow stops without a manual signal.
      if (this.maxSteps > 0) {
        this.stepsExecuted += 1;
        if (this.stepsExecuted > this.maxSteps) {
          const msg = maxStepsTrippedMessage(this.maxSteps);
          this.emitter.emitLog("LOGERR", msg);
          this.abort();
          return this.mergeStepResult(accOut, accErr, { status: 1, output: "", error: msg });
        }
      }
      if (step.type === "say") {
        let message: string;
        if (step.message.kind === "inline_script") {
          const shebang = shebangForLang(step.message.lang);
          const result = await this.executeInlineScript(scope, step.message.body, shebang, step.message.args);
          if (result.status !== 0) return this.mergeStepResult(accOut, accErr, result);
          message = forceValue(result);
        } else if (step.message.kind === "literal") {
          const ir = await this.interpolateWithCaptures(literalText(step.message.raw), scope);
          if (!ir.ok) return this.mergeStepResult(accOut, accErr, ir.result);
          message = ir.value;
        } else if (step.message.kind === "coalesce") {
          const r = await this.resolveCoalesce(scope, step.message.coalesce);
          if (!r.ok) return this.mergeStepResult(accOut, accErr, r.result);
          message = r.value;
        } else {
          return this.mergeStepResult(accOut, accErr, {
            status: 1,
            output: "",
            error: `unsupported ${step.level} message kind: ${step.message.kind}`,
          });
        }
        if (step.level === "fail") {
          return this.mergeStepResult(accOut, accErr, { status: 1, output: "", error: message });
        }
        const eventLevel =
          step.level === "log" ? "LOG"
          : step.level === "logwarn" ? "LOGWARN"
          : "LOGERR";
        this.emitter.emitLog(eventLevel, message);
        const chunk = `${message}\n`;
        if (step.level === "log") {
          accOut += chunk;
          io?.appendOut(chunk);
        } else {
          accErr += chunk;
          io?.appendErr(chunk);
        }
        continue;
      }
      if (step.type === "return") {
        const value = step.value;
        if (value.kind === "literal") {
          const decoded = literalText(value.raw);
          // `return r.user.name` in a `: T?` def (optional values): an absent
          // optional source returns absence, which the caller binds as absent. Only
          // a record / absent base can be absent; a handle / plain base never is.
          const wholePath = wholeInterpolationPath(decoded);
          const wholeBase = wholePath === undefined ? undefined : parseFieldPath(wholePath).base;
          if (
            wholePath !== undefined &&
            wholeBase !== undefined &&
            (scope.absent?.has(wholeBase) || scope.records?.has(wholeBase)) &&
            !this.readOptionalSource(scope, wholePath).present
          ) {
            return this.mergeStepResult(accOut, accErr, { status: 0, output: "", error: "", returnValue: "", returnAbsent: true });
          }
          // `return r` / `return r.changes`: a record-typed binding propagates its
          // parsed record so a typed caller binds it; the string value (canonical
          // JSON) is still set for the entry return file and string callers.
          // Interpolate first: it forces an async handle base, so a resolved typed
          // result is in scope when its typed value is read.
          const retIr = await this.interpolateWithCaptures(decoded, scope);
          if (!retIr.ok) return this.mergeStepResult(accOut, accErr, retIr.result);
          // `return 3` / `return false` (a typed def only, by the validator) carries its JSON value.
          const rec = literalScalar(value.raw) ?? this.recordForWholeInterp(scope, decoded);
          returnValue = retIr.value;
          return this.mergeStepResult(accOut, accErr, {
            status: 0,
            output: "",
            error: "",
            returnValue,
            ...(rec !== undefined ? { returnRecord: rec } : {}),
          });
        }
        // `return <call>()` / `return <inline_script>()` propagates the callee's
        // output handle: the def's return value is the callee's bytes on disk
        // (`valueFile`), NOT slurped here. The caller slurps only at its own
        // force site — so `stdin wrap() -> sink()` streams the file while
        // `const y = wrap()` reads it. Printing the entry def's return streams
        // the file to the user rather than pulling it through V8.
        if (value.kind === "call" || value.kind === "inline_script") {
          const r = value.kind === "call"
            ? await this.executeRunRef(scope, value.callee.value, value.args)
            : await this.executeInlineScript(
                scope,
                value.body,
                shebangForLang(value.lang),
                value.args,
              );
          if (r.status !== 0) return this.mergeStepResult(accOut, accErr, r);
          return this.mergeStepResult(accOut, accErr, {
            status: 0,
            output: "",
            error: "",
            ...(r.returnValue !== undefined ? { returnValue: r.returnValue } : {}),
            ...(r.valueFile ? { valueFile: r.valueFile } : {}),
            // A typed def / script returned via `return typed()` carries its record.
            ...(r.returnRecord !== undefined ? { returnRecord: r.returnRecord } : {}),
            // A `: T?` def returning `return f()` where f returned absent.
            ...(r.returnAbsent ? { returnAbsent: true } : {}),
          });
        }
        const r = await this.evaluateExpr(scope, value, undefined, io);
        accOut += r.output;
        if (!r.ok) return this.mergeStepResult(accOut, accErr, r.result);
        returnValue = r.value;
        // `return { … }` / `return [ … ]` carries the built record so a typed
        // caller binds it; the canonical-JSON string is set for string contexts.
        return this.mergeStepResult(accOut, accErr, {
          status: 0,
          output: "",
          error: "",
          returnValue,
          ...(r.record !== undefined ? { returnRecord: r.record } : {}),
        });
      }
      if (step.type === "send") {
        const defCtxStack = this.getDefCtxStack();
        const ctx = defCtxStack[defCtxStack.length - 1];
        if (!ctx) {
          return this.mergeStepResult(accOut, accErr, {
            status: 1,
            output: "",
            error: SEND_OUTSIDE_DEF_CONTEXT_ERROR,
          });
        }
        let payload = "";
        const sendValue = step.value;
        if (sendValue.kind === "record_lit" || sendValue.kind === "array_lit") {
          const built = await this.buildLiteralValue(scope, sendValue, io);
          accOut += built.output;
          if (!built.ok) return this.mergeStepResult(accOut, accErr, built.result);
          payload = canonicalText(built.value);
        } else if (sendValue.kind === "literal") {
          const sendIr = await this.interpolateWithCaptures(literalText(sendValue.raw), scope);
          if (!sendIr.ok) return this.mergeStepResult(accOut, accErr, sendIr.result);
          payload = sendIr.value;
        } else if (sendValue.kind === "call") {
          const r = await this.executeRunRef(scope, sendValue.callee.value, sendValue.args);
          if (r.status !== 0) return this.mergeStepResult(accOut, accErr, r);
          payload = forceValue(r);
        } else if (sendValue.kind === "coalesce") {
          const r = await this.resolveCoalesce(scope, sendValue.coalesce);
          if (!r.ok) return this.mergeStepResult(accOut, accErr, r.result);
          payload = r.value;
        } else if (sendValue.kind === "comprehension") {
          const built = await this.buildComprehension(scope, sendValue, io);
          accOut += built.output;
          if (!built.ok) return this.mergeStepResult(accOut, accErr, built.result);
          payload = canonicalText(built.value);
        } else {
          return this.mergeStepResult(accOut, accErr, {
            status: 1,
            output: "",
            error: `unsupported send value kind: ${sendValue.kind}`,
          });
        }
        this.inboxSeq += 1;
        const seqPadded = String(this.inboxSeq).padStart(3, "0");
        const senderName = ctx.defName;
        // Validator (validateChannelRef) has already proven that an `alias.name`
        // token refers to an existing imported channel. Routes are registered
        // under the bare channel name, so strip the alias prefix so the same
        // key resolves regardless of how the send was spelled.
        const dotIdx = step.channel.indexOf(".");
        const channelKey = dotIdx >= 0 ? step.channel.slice(dotIdx + 1) : step.channel;
        const msg: InboxMsg = {
          channel: channelKey,
          content: payload,
          sender: senderName,
          seqPadded,
        };
        let targetCtx = ctx;
        let routed = false;
        // Walk the enclosing defs of the SENDING branch (its own copy of the
        // stack) so an interleaved sibling branch cannot redirect this send.
        for (let i = defCtxStack.length - 1; i >= 0; i -= 1) {
          if (defCtxStack[i]!.routes.has(channelKey)) {
            targetCtx = defCtxStack[i]!;
            routed = true;
            break;
          }
        }
        targetCtx.queue.push(msg);
        if (routed) {
          const inboxFileDir = join(this.runDir, "inbox");
          mkdirSync(inboxFileDir, { recursive: true });
          writeFileSync(join(inboxFileDir, `${seqPadded}-${channelKey}.txt`), payload, "utf8");
        }
        this.emitter.emitInbox({
          type: "INBOX_ENQUEUE",
          ts: nowIso(),
          run_id: this.runId,
          channel: msg.channel,
          sender: msg.sender,
          inbox_seq: msg.seqPadded,
          event_version: 1,
        });
        continue;
      }
      if (step.type === "const") {
        const v = step.value;
        if (v.kind === "record_lit" || v.kind === "array_lit") {
          // Build the value field by field, with the const name as the error path
          // base (`responses.agent2: …`), and store it canonical in `records`.
          const built = await this.buildLiteralValue(scope, v, io, step.name);
          accOut += built.output;
          if (!built.ok) return this.mergeStepResult(accOut, accErr, built.result);
          this.bindCapture(scope, step.name, built.value, canonicalText(built.value));
          continue;
        }
        if (v.kind === "literal") {
          const decoded = literalText(v.raw);
          // `const name = r.user.name` (optional values): binding an absent optional
          // source carries absence, so a later `name ?? default` yields the default.
          // Only when the base is a record binding or an absent binding — a handle /
          // plain-string base is resolved by the normal interpolation path below.
          const wholePath = wholeInterpolationPath(decoded);
          const wholeBase = wholePath === undefined ? undefined : parseFieldPath(wholePath).base;
          if (
            wholePath !== undefined &&
            wholeBase !== undefined &&
            (scope.absent?.has(wholeBase) || scope.records?.has(wholeBase)) &&
            !this.readOptionalSource(scope, wholePath).present
          ) {
            bindAbsent(scope, step.name);
            continue;
          }
          scope.absent?.delete(step.name);
          // Force an async handle base first, so `const m = h.n` reads the typed result.
          const handleErr = await this.resolveHandlesInInput(scope, decoded);
          if (handleErr) return this.mergeStepResult(accOut, accErr, handleErr);
          // An annotated `const n: number = 3` binds its literal typed only when the
          // annotation names that scalar type, so an unchecked run (no validator)
          // never turns `const s: string = 3` into a number.
          const ann = step.annotation;
          const annotatedRaw = ann?.kind === "scalar" && typeof literalScalar(v.raw) === ann.type ? v.raw : undefined;
          if (bindTypedConst(scope, step.name, decoded, annotatedRaw)) continue;
          const exprIr = await this.interpolateWithCaptures(decoded, scope);
          if (!exprIr.ok) return this.mergeStepResult(accOut, accErr, exprIr.result);
          bindText(scope, step.name, exprIr.value);
          continue;
        }
        if (v.kind === "call" && v.async) {
          asyncCounter += 1;
          const promise = this.runInAsyncBranch(asyncCounter, () =>
            this.executeRunRef(scope, v.callee.value, v.args),
          );
          const handleId = this.handles.create(v.callee.value, promise);
          localHandleIds.push(handleId);
          this.bindHandle(scope, step.name, handleId);
          continue;
        }
        const r = await this.evaluateExpr(scope, v, step.name, io);
        accOut += r.output;
        if (!r.ok) return this.mergeStepResult(accOut, accErr, r.result);
        // Prompt handlers bind via captureName side effect inside runPromptStep;
        // all other Expr kinds bind here. A typed script call carries a record,
        // bound into `records` (not `vars`) so `name.field` reads walk it. A `: T?`
        // def call that returned absent binds the capture as absent (optional values).
        if (v.kind !== "prompt") {
          if (r.absent) {
            bindAbsent(scope, step.name);
          } else {
            scope.absent?.delete(step.name);
            this.bindCapture(scope, step.name, r.record, r.value);
          }
        }
        continue;
      }
      if (step.type === "exec") {
        const body = step.body;
        if (body.kind === "call" && body.async) {
          asyncCounter += 1;
          const ref = body.callee.value;
          const promise = this.runInAsyncBranch(asyncCounter, async () =>
            (await this.runWithFailurePolicy(step, scope, () =>
              this.executeRunRef(scope, ref, body.args),
            )).result,
          );
          const handleId = this.handles.create(ref, promise);
          localHandleIds.push(handleId);
          if (step.captureName) this.bindHandle(scope, step.captureName, handleId);
          continue;
        }
        if (body.kind === "call") {
          // Streaming pipeline (`stdin gen() -> upper() -> count()`): stages run
          // concurrently through bounded buffers and overlap. `recover` is
          // rejected at parse time, so only capture and a one-shot `catch` apply.
          if (step.stdin && this.isPipeline(step)) {
            const outcome = await this.runWithFailurePolicy(step, scope, () =>
              this.executePipeline(scope, step),
            );
            const term = this.applyExecOutcome(step, scope, outcome);
            if (term) return this.mergeStepResult(accOut, accErr, term);
            continue;
          }
          // Plain `stdin <value> -> script()` connect: resolve the value / bound
          // handle once, before any recover retries — the same source (bytes, or
          // an on-disk handle) is piped to the child on every attempt.
          let stdinSource: StdinSource | undefined;
          if (step.stdin) {
            const sr = await this.resolveStdin(scope, step.stdin);
            if (!sr.ok) {
              if (step.catch) {
                const rr = await this.runRecoverBody(scope, step.catch, sr.result);
                if (rr.status !== 0 || this.stepReturned(rr)) return this.mergeStepResult(accOut, accErr, rr);
                continue;
              }
              return this.mergeStepResult(accOut, accErr, sr.result);
            }
            stdinSource = sr.source;
          }
          const outcome = await this.runWithFailurePolicy(step, scope, () =>
            this.executeRunRef(scope, body.callee.value, body.args, stdinSource),
          );
          const term = this.applyExecOutcome(step, scope, outcome);
          if (term) return this.mergeStepResult(accOut, accErr, term);
          continue;
        }
        if (body.kind === "inline_script") {
          const shebang = shebangForLang(body.lang);
          const callArgs = body.args;
          // Streaming pipeline whose final stage is an inline script; stages run
          // concurrently through bounded buffers. `recover` is rejected at parse.
          if (step.stdin && this.isPipeline(step)) {
            const outcome = await this.runWithFailurePolicy(step, scope, () =>
              this.executePipeline(scope, step),
            );
            const term = this.applyExecOutcome(step, scope, outcome);
            if (term) return this.mergeStepResult(accOut, accErr, term);
            continue;
          }
          let stdinSource: StdinSource | undefined;
          if (step.stdin) {
            const sr = await this.resolveStdin(scope, step.stdin);
            if (!sr.ok) {
              if (step.catch) {
                const rr = await this.runRecoverBody(scope, step.catch, sr.result);
                if (rr.status !== 0 || this.stepReturned(rr)) return this.mergeStepResult(accOut, accErr, rr);
                continue;
              }
              return this.mergeStepResult(accOut, accErr, sr.result);
            }
            stdinSource = sr.source;
          }
          const outcome = await this.runWithFailurePolicy(step, scope, () =>
            this.executeInlineScript(scope, body.body, shebang, callArgs, stdinSource),
          );
          const term = this.applyExecOutcome(step, scope, outcome);
          if (term) return this.mergeStepResult(accOut, accErr, term);
          continue;
        }
        if (body.kind === "prompt") {
          const inv = await this.resolvePromptInvocation(scope, body);
          if (!inv.ok) return this.mergeStepResult(accOut, accErr, inv.result);
          if (inv.returns !== undefined && !step.captureName) {
            return this.mergeStepResult(accOut, accErr, {
              status: 1,
              output: "",
              error: 'prompt with "returns" schema must capture to a variable',
            });
          }
          const r = await this.runPromptStep(inv.promptScope, inv.raw, inv.returns, step.captureName, io, inv.useEnv);
          accOut += r.output;
          if (!r.ok) return this.mergeStepResult(accOut, accErr, r.result);
          // Named-prompt captures bind into the current scope, not the def-site child scope.
          if (step.captureName && inv.promptScope !== scope) {
            this.copyCaptureAcross(inv.promptScope, scope, step.captureName);
          }
          continue;
        }
        if (body.kind === "match") {
          const matchResult = await this.evaluateMatch(scope, body.match);
          if (!matchResult.ok) return this.mergeStepResult(accOut, accErr, matchResult.result);
          if (step.captureName) this.bindCapture(scope, step.captureName, matchResult.record, matchResult.value);
          continue;
        }
        return this.mergeStepResult(accOut, accErr, {
          status: 1,
          output: "",
          error: `unsupported exec body kind in runtime: ${body.kind}`,
        });
      }
      if (step.type === "if") {
        // Calls in the condition run as steps here (siblings of the body's steps);
        // a failing one fails the `if` like a failing call statement.
        const held = await evalCondition(step.cond, this.conditionHost(scope));
        if (!held.ok) return this.mergeStepResult(accOut, accErr, held.result);
        const branch = held.met ? step.body : step.elseBody;
        if (branch) {
          const bodyResult = await this.executeSteps(blockChildScope(scope), branch, io);
          if (bodyResult.status !== 0 || this.stepReturned(bodyResult)) {
            return this.mergeStepResult(accOut, accErr, bodyResult);
          }
          accOut += bodyResult.output;
          accErr += bodyResult.error;
        }
        continue;
      }
      if (step.type === "for_each") {
        const src = await this.resolveArraySource(scope, step.sourceVar, step.coalesce);
        if (!src.ok) return this.mergeStepResult(accOut, accErr, src.result);
        const term = await this.runForBody(scope, step, src.elements, io);
        if (term.status !== 0 || this.stepReturned(term)) return this.mergeStepResult(accOut, accErr, term);
        accOut += term.output;
        accErr += term.error;
        continue;
      }
    }
    // Implicit join: await all unresolved handles created in this scope before returning.
    if (localHandleIds.length > 0) {
      const failures: string[] = [];
      const collectResult = (handleRef: string, result: StepResult): void => {
        if (result.status !== 0) {
          failures.push(`run async ${handleRef}: ${result.error}`);
          accOut += result.output;
          accErr += result.error;
        } else {
          accOut += result.output;
          // An async branch that recovered via `return X` propagates that value
          // to the parent workflow, mirroring sync ensure/run+catch semantics.
          if (result.recoverReturn && result.returnValue !== undefined && returnValue === undefined) {
            returnValue = result.returnValue;
            returnRecord = result.returnRecord;
          }
        }
      };
      for (const handleId of localHandleIds) {
        const handleRef = this.handles.refOf(handleId);
        if (handleRef === undefined) continue;
        try {
          // `resolve` returns the cached result for an already-resolved handle,
          // so this covers both the pending and the settled cases.
          collectResult(handleRef, await this.handles.resolve(handleId));
        } catch (err) {
          failures.push(`run async ${handleRef}: ${String(err)}`);
        }
      }
      if (failures.length > 0) {
        const aggregated = failures.length === 1
          ? failures[0]!
          : `${failures.length} async steps failed:\n${failures.join("\n")}`;
        return { status: 1, output: accOut, error: accErr + aggregated };
      }
    }
    return {
      status: 0,
      output: accOut,
      error: accErr,
      returnValue,
      ...(returnRecord !== undefined ? { returnRecord } : {}),
    };
  }

  /** Build dispatch scope that binds message/channel/sender to the target workflow's declared param names. */
  private buildInboxDispatchScope(scope: Scope, target: string, msg: InboxMsg): Scope {
    const dispatchVars = new Map(scope.vars);
    const resolved = resolveDefRef(this.graph, scope.filePath, { value: target, loc: { line: 1, col: 1 } });
    const params = resolved?.def.params ?? [];
    const values = [msg.content, msg.channel, msg.sender];
    params.forEach((name, i) => {
      if (i < values.length) dispatchVars.set(name, values[i]);
    });
    return { filePath: scope.filePath, vars: dispatchVars, handles: cloneHandles(scope), env: scope.env };
  }

  private async drainWorkflowQueue(scope: Scope, ctx: WorkflowContext): Promise<StepResult> {
    const limit = resolveInboxDispatchLimit(this.env);
    let cursor = 0;
    while (cursor < ctx.queue.length) {
      if (cursor >= limit) {
        const blocker = ctx.queue[cursor]!;
        return {
          status: 1,
          output: "",
          error: `E_INBOX_DISPATCH_LIMIT: drained ${limit} messages without quiescing — likely a circular send (channel "${blocker.channel}"); raise JAIPH_INBOX_MAX_DISPATCH if intentional`,
        };
      }
      const msg = ctx.queue[cursor]!;
      cursor += 1;
      const targets = ctx.routes.get(msg.channel) ?? [];
      if (targets.length === 0) continue;
      for (const target of targets) {
        this.emitter.emitInbox({
          type: "INBOX_DISPATCH_START",
          ts: nowIso(),
          run_id: this.runId,
          channel: msg.channel,
          sender: msg.sender,
          inbox_seq: msg.seqPadded,
          target,
          event_version: 1,
        });
        const t0 = Date.now();
        const resolved = resolveDefRef(this.graph, scope.filePath, { value: target, loc: { line: 1, col: 1 } });
        const n = resolved?.def.params.length ?? 0;
        const inboxArgs = [msg.content, msg.channel, msg.sender].slice(0, n);
        const dispatch = await this.executeRunRef(
          this.buildInboxDispatchScope(scope, target, msg),
          target,
          inboxArgs,
        );
        this.emitter.emitInbox({
          type: "INBOX_DISPATCH_COMPLETE",
          ts: nowIso(),
          run_id: this.runId,
          channel: msg.channel,
          sender: msg.sender,
          inbox_seq: msg.seqPadded,
          target,
          status: dispatch.status,
          elapsed_ms: Date.now() - t0,
          event_version: 1,
        });
        if (dispatch.status !== 0) return dispatch;
      }
    }
    return { status: 0, output: "", error: "" };
  }

  private mockKey(filePath: string, name: string): string {
    return `${filePath}::${name}`;
  }

  /** Run a mock body; `real` (a mocked def) types the mock's parameters by position (see `mockParamDef`). */
  private dispatchMockBody(ref: string, mockDef: MockBodyDef, args: string[], real?: { def: Def; filePath: string }): Promise<StepResult> {
    return executeMockBodyDef({
      ref,
      mockDef,
      args,
      env: this.env,
      cwd: this.cwd,
      executeStepsBack: (params, stepArgs, steps) => {
        const scope: Scope = {
          filePath: this.graph.entryFile,
          vars: new Map<string, string>(),
          env: { ...this.env },
          declaredParamNames: params,
        };
        params.forEach((name, i) => {
          if (i < stepArgs.length) scope.vars.set(name, stepArgs[i]);
        });
        if (real) materializeTypedParams(scope, mockParamDef(real.def, params), real.filePath, this.typeWorld());
        return this.executeSteps(scope, steps);
      },
    });
  }

  /**
   * Build the argv for a call from its typed `Arg[]` — one argv element per
   * `Arg`, so an empty-string literal (`show("", "b")`) is its own argument and
   * a literal that contains spaces / quotes / commas / `)` / `${…}` arrives
   * byte-exact. A `var` interpolates `${name}` (dotted names resolve via JSON
   * field access); a `literal` that is a nested managed call (`foo(bar(x))`,
   * `foo('echo'(x))`) runs through the nested-call path and contributes its
   * captured output; any other literal decodes its stored quoted form and
   * interpolates. Already-resolved argv (plain `string[]`, e.g. inbox dispatch)
   * passes through unchanged.
   */
  private async resolveArgs(
    scope: Scope,
    args: Arg[] | string[] | undefined,
    absentOut?: Set<number>,
  ): Promise<string[] | StepResult> {
    const resolved: string[] = [];
    for (const arg of args ?? []) {
      if (typeof arg === "string") {
        resolved.push(arg);
        continue;
      }
      if (arg.kind === "var") {
        // An absent optional source (`greet(who)` / `greet(r.user.name)` where the
        // source is absent) passes its absence through to the callee's optional
        // parameter rather than collapsing to "" (optional values, rule 7). A handle
        // base is never an optional source, so keep its existing force path.
        const base = parseFieldPath(arg.name).base;
        if (absentOut && !scope.handles?.has(base) && !this.readOptionalSource(scope, arg.name).present) {
          absentOut.add(resolved.length);
          resolved.push("");
          continue;
        }
        const ref = `\${${arg.name}}`;
        const handleErr = await this.resolveHandlesInInput(scope, ref);
        if (handleErr) return handleErr;
        resolved.push(interpolate(ref, scope.vars, scope.env, undefined, this.moduleFieldFor(scope), recordPathResolver(scope), scope.declaredParamNames));
        continue;
      }
      if (arg.kind === "record_lit") {
        // A comprehension argument produces its array through the general evaluator
        // (its value is already canonical text); a data-only record / array literal
        // widens to canonical JSON.
        if (arg.value.kind === "comprehension") {
          const r = await this.evaluateExpr(scope, arg.value, undefined, undefined);
          if (!r.ok) return r.result;
          resolved.push(r.value);
          continue;
        }
        const litExpr = arg.value as Extract<Expr, { kind: "record_lit" | "array_lit" }>;
        const built = await this.buildLiteralValue(scope, litExpr, undefined);
        if (!built.ok) return built.result;
        resolved.push(canonicalText(built.value));
        continue;
      }
      if (arg.kind === "coalesce") {
        // `f(<optional source> ?? <default>)` — a definite value widened to text.
        const r = await this.resolveCoalesce(scope, arg.coalesce);
        if (!r.ok) return r.result;
        resolved.push(r.value);
        continue;
      }
      // A literal that is a whole nested managed call: run it and capture.
      const nested = parseNestedCallArg(arg.raw);
      if (nested && nested.rest.trim() === "") {
        const result = nested.kind === "inline_script"
          ? await this.executeInlineScript(scope, nested.body, shebangForLang(nested.lang), nested.args)
          : await this.executeRunRef(scope, nested.ref, nested.args);
        if (result.status !== 0) return result;
        resolved.push(forceValue(result));
        continue;
      }
      // Plain literal: strip quote delimiters (the same way the old argument
      // tokenizer did), then interpolate.
      const text = decodeCallArgLiteral(arg.raw);
      const handleErr = await this.resolveHandlesInInput(scope, text);
      if (handleErr) return handleErr;
      resolved.push(interpolate(text, scope.vars, scope.env, undefined, this.moduleFieldFor(scope), recordPathResolver(scope), scope.declaredParamNames));
    }
    return resolved;
  }

  /**
   * Resolve a plain `stdin <value> -> script()` connect operand to the bytes /
   * on-disk handle fed to the child. The operand is always a `literal` (the
   * parser normalizes bare / interpolation forms to a quoted literal); a call /
   * inline-script producer is a pipeline and streams live through
   * `executePipeline` instead, never here. A bare `"${ident}"` naming a bound
   * output handle (a `recover` / `catch` failure) streams that handle's file;
   * any other value interpolates and strips the outer quotes like a `const`.
   */
  private async resolveStdin(
    scope: Scope,
    stdinExpr: Expr,
  ): Promise<{ ok: true; source: StdinSource } | { ok: false; result: StepResult }> {
    // `stdin <optional source> ?? <default> -> script()`: feed the coalesced bytes.
    if (stdinExpr.kind === "coalesce") {
      const r = await this.resolveCoalesce(scope, stdinExpr.coalesce);
      if (!r.ok) return { ok: false, result: r.result };
      return { ok: true, source: { kind: "bytes", bytes: r.value } };
    }
    const raw = stdinExpr.kind === "literal" ? stdinExpr.raw : "";
    // A bare `"${ident}"` naming an output-handle var (a `recover`/`catch`
    // binding) streams that handle's file — `stdin failure -> sink()` never
    // slurps the failed step's stdout into memory.
    const bare = raw.match(BARE_HANDLE_RE);
    if (bare) {
      const handleId = scope.handles?.get(bare[1]!);
      if (handleId !== undefined) {
        const r = await this.handles.resolve(handleId);
        if (r.status !== 0) return { ok: false, result: r };
        return { ok: true, source: handleStdinSource(r) };
      }
    }
    const ir = await this.interpolateWithCaptures(literalText(raw), scope);
    if (!ir.ok) return { ok: false, result: ir.result };
    return { ok: true, source: { kind: "bytes", bytes: ir.value } };
  }

  /**
   * Run one live pipeline stage (a script call or inline script) with `source`
   * on its stdin. `onSpawn` fires the moment the child is spawned so the caller
   * can tee this stage's live stdout into the next stage's link. Each stage is
   * its own managed step in the progress tree.
   */
  private runPipelineStage(
    scope: Scope,
    stage: Expr,
    source: StdinSource | undefined,
    onSpawn?: (stdout: Readable | undefined) => void,
    endGate?: Promise<unknown>,
  ): Promise<StepResult> {
    if (stage.kind === "inline_script") {
      const shebang = shebangForLang(stage.lang);
      return this.executeInlineScript(scope, stage.body, shebang, stage.args, source, onSpawn, endGate);
    }
    if (stage.kind === "call") {
      return this.executeRunRef(scope, stage.callee.value, stage.args, source, onSpawn, endGate);
    }
    return Promise.resolve({ status: 1, output: "", error: "internal: invalid stdin pipeline stage" });
  }

  /**
   * True when the exec step's `stdin` clause is a streaming pipeline (producer
   * is a call, or there is at least one intermediate stage) rather than a plain
   * `stdin <value> -> script()` connect. Mirrors the parser's pipeline test.
   */
  private isPipeline(step: Extract<StepDef, { type: "exec" }>): boolean {
    const p = step.stdin;
    if (!p) return false;
    if ((step.stages?.length ?? 0) > 0) return true;
    return p.kind === "call" || p.kind === "inline_script";
  }

  /**
   * True when a producer call ref resolves to a `def`. A def is not a single
   * subprocess, so a def producer runs to completion and feeds its on-disk
   * output handle into the live chain; a script producer streams live.
   */
  private producerIsDef(scope: Scope, ref: string): boolean {
    if (!ref.includes(".")) {
      const local = scope.locals?.get(ref);
      if (local?.kind === "def") return true;
      if (local?.kind === "script") return false;
    }
    return resolveDefRef(this.graph, scope.filePath, { value: ref, loc: { line: 1, col: 1 } }) !== null;
  }

  /**
   * Execute a streaming stdin pipeline. Every script/inline stage runs
   * concurrently: each stage tees its stdout (writes `.out` and pipes into the
   * next stdin) so producer and consumer overlap, the audit log is complete, and
   * peak RSS stays independent of the payload. A def producer runs to completion
   * first (its on-disk handle streams in); a value producer resolves to bytes.
   * The pipeline result is the first non-zero stage, or the final stage on
   * success (which feeds `const` capture / `return`). `catch` is applied by the
   * caller; `recover` is rejected at parse time.
   */
  private async executePipeline(
    scope: Scope,
    step: Extract<StepDef, { type: "exec" }>,
  ): Promise<StepResult> {
    const producer = step.stdin!;
    const liveStages: Expr[] = [];
    let upstream: StdinSource | undefined;
    if (producer.kind === "call" && this.producerIsDef(scope, producer.callee.value)) {
      const r = await this.executeRunRef(scope, producer.callee.value, producer.args);
      if (r.status !== 0) return r;
      upstream = handleStdinSource(r);
    } else if (producer.kind === "call" || producer.kind === "inline_script") {
      liveStages.push(producer);
    } else {
      const sr = await this.resolveStdin(scope, producer);
      if (!sr.ok) return sr.result;
      upstream = sr.source;
    }
    for (const stage of step.stages ?? []) liveStages.push(stage);
    liveStages.push(step.body);

    // One promise per adjacent pair, resolved with the upstream stage's live
    // stdout the moment it spawns. The downstream stage awaits it and pipes
    // that stdout into its stdin (tee: the upstream also writes `.out`), so all
    // stages still spawn back-to-back and run concurrently. Each promise is
    // also resolved with `undefined` when its stage settles, so a stage that
    // never spawns (an arg-resolution failure) can't hang the downstream — it
    // just reads EOF.
    const boundaries = liveStages.length - 1;
    const stdoutResolvers: Array<(s: Readable | undefined) => void> = [];
    const upstreamStdout: Array<Promise<Readable | undefined>> = Array.from(
      { length: boundaries },
      (_unused, j) => new Promise<Readable | undefined>((res) => { stdoutResolvers[j] = res; }),
    );
    // Built in order so stage `i` can gate its STEP_END emit on stage `i - 1`'s
    // completion. The stages still run fully concurrently — each stage's process
    // spawns and streams inside `runPipelineStage`; only the progress-tree
    // STEP_END emit waits on the upstream stage, so completions render in pipeline
    // order regardless of how the childrens' `close` events race across platforms.
    const running: Array<Promise<StepResult>> = [];
    for (let i = 0; i < liveStages.length; i++) {
      const stage = liveStages[i]!;
      const hasDownstream = i < boundaries;
      const endGate = i > 0 ? running[i - 1] : undefined;
      running.push((async () => {
        let source: StdinSource | undefined;
        if (i === 0) {
          source = upstream;
        } else {
          const prev = await upstreamStdout[i - 1]!;
          source = prev ? { kind: "fd", stream: prev } : undefined;
        }
        // A non-terminal stage hands its stdout to the next stage the instant it
        // spawns; the terminal stage gets no onSpawn, so it captures normally.
        const onSpawn = hasDownstream
          ? (stdout: Readable | undefined): void => stdoutResolvers[i]!(stdout)
          : undefined;
        try {
          return await this.runPipelineStage(scope, stage, source, onSpawn, endGate);
        } finally {
          if (hasDownstream) stdoutResolvers[i]!(undefined);
        }
      })());
    }

    const settled = await Promise.all(running);
    for (const r of settled) {
      if (r.status !== 0) return r; // first non-zero stage is the pipeline failure
    }
    return settled[settled.length - 1]!;
  }

  private async executeRunRef(
    scope: Scope,
    ref: string,
    callArgs: Arg[] | string[] | undefined,
    stdin?: StdinSource,
    onSpawn?: (stdout: Readable | undefined) => void,
    endGate?: Promise<unknown>,
  ): Promise<StepResult> {
    const absentArgs = new Set<number>();
    const resolvedArgs = await this.resolveArgs(scope, callArgs, absentArgs);
    if (!Array.isArray(resolvedArgs)) return resolvedArgs;
    const args = resolvedArgs;
    // Nested (def-local) declarations shadow module symbols and win first.
    if (!ref.includes(".")) {
      const local = scope.locals?.get(ref);
      if (local?.kind === "def") {
        return this.executeLocalDef(scope, local.def, args, absentArgs);
      }
      if (local?.kind === "script") {
        const sc = local.script;
        // Sterile subprocess env + this script's `use` grant (same as a module
        // script). Enclosing bindings are NOT exported; args arrive as argv.
        const scriptEnv = this.buildScriptSpawnEnv(scope.env, sc.use);
        const fileName = nestedScriptName(sc.name, sc.body, sc.lang, sc.use);
        return this.executeManagedStep(
          "script",
          ref,
          args,
          async (io) =>
            runTypedScript(this.typeWorld(), sc, scope.filePath, io, (tio) =>
              this.executeScript(scope.filePath, fileName, args, scriptEnv, tio, stdin, onSpawn),
            ),
          undefined,
          endGate,
        );
      }
      // A local `prompt` reached via `run` is a validation error; fall through
      // to module resolution, which reports "Unknown run target".
    }
    const resolvedDef = resolveDefRef(this.graph, scope.filePath, { value: ref, loc: { line: 1, col: 1 } });
    if (resolvedDef) {
      const mk = this.mockKey(resolvedDef.filePath, resolvedDef.def.name);
      const mockBody = this.mockBodies.get(mk);
      if (mockBody !== undefined) {
        // A mock body replaces a typed def's compile-checked body, so its
        // produced value is validated against `: T` when it finishes.
        return this.executeManagedStep("def", ref, args, () =>
          dispatchTypedDefMock(this.typeWorld(), resolvedDef.def, resolvedDef.filePath, mockBody.line, () =>
            this.dispatchMockBody(ref, mockBody, args, resolvedDef),
          ), resolvedDef.def.params);
      }
      return this.executeDef(resolvedDef.filePath, resolvedDef.def.name, scope, args, true, absentArgs);
    }
    const resolvedScript = resolveScriptRef(this.graph, scope.filePath, ref);
    if (resolvedScript) {
      const mk = this.mockKey(resolvedScript.filePath, resolvedScript.script.name);
      const mockBody = this.mockBodies.get(mk);
      if (mockBody !== undefined) {
        // A mock body replaces a typed script's real body, so its trimmed stdout
        // is strictly checked against `returns T` when it finishes.
        return this.executeManagedStep("script", ref, args, () =>
          dispatchTypedScriptMock(this.typeWorld(), resolvedScript.script, resolvedScript.filePath, mockBody.line, () =>
            this.dispatchMockBody(ref, mockBody, args),
          ));
      }
      // Sterile script env: base process mechanics + runtime contract keys +
      // this script's `use` keys intersected with the `--env` grant. Both the
      // env and the emitted file are taken from the module this call resolves
      // to, so a same-named script in another module never shadows this one.
      const scriptEnv = this.buildScriptSpawnEnv(scope.env, resolvedScript.script.use);
      const fileName = moduleScriptFileName(resolvedScript.filePath, resolvedScript.script.name);
      return this.executeManagedStep(
        "script",
        ref,
        args,
        async (io) =>
          runTypedScript(this.typeWorld(), resolvedScript.script, resolvedScript.filePath, io, (tio) =>
            this.executeScript(resolvedScript.filePath, fileName, args, scriptEnv, tio, stdin, onSpawn),
          ),
        undefined,
        endGate,
      );
    }
    return { status: 1, output: "", error: `Unknown run target: ${ref}` };
  }

  /**
   * Execute a prompt step, stream output to artifacts, and bind the captured
   * value (and per-field exports when a returns schema is set) into `scope`.
   * Returns the chunk of stdout to add to the caller's accumulator.
   *
   * Transport-failure backoff: a non-zero exit from `executePrompt` (spawn
   * failure, backend non-zero exit, codex HTTP error) is retried on the
   * configured delay schedule (default: 15s → 1m → 10m → 30m → 2h, 6 attempts
   * total). Each attempt is a fresh `executePrompt` call with its own
   * PROMPT_START/PROMPT_END and STEP_START/STEP_END events. Backoff composes
   * *below* `recover`/`catch`: retries are exhausted before the failure
   * reaches the enclosing recover loop. Deterministic post-processing
   * failures (invalid JSON, schema validation) are not retried — they fail
   * identically on re-run.
   */
  /**
   * Resolve a prompt expression to the concrete body/returns/env to run. For an
   * anonymous prompt this is the in-scope raw + returns. For a named-prompt
   * invocation (`prompt foo(args)`) it resolves the module-level `PromptDef`,
   * binds parameters to the resolved argument values in a fresh definition-site
   * scope, and computes the `use` env (granted host keys) injected on top of the
   * scrubbed agent env.
   */
  /**
   * Bind a named prompt's parameters positionally into `childVars`, applying a
   * declared default (`prompt greet(name: string = "x")`, parameter defaults) when
   * the argument is omitted or an absent `T?` source — so absence never reaches the
   * body. A missing argument to a parameter without a default binds `""`, as before.
   * Returns a failure `StepResult` if a default could not resolve, else `undefined`.
   */
  private async bindPromptParams(
    prompt: PromptDef,
    argValues: string[],
    absentArgs: Set<number>,
    childVars: Map<string, string>,
    defaultScope: Scope,
  ): Promise<StepResult | undefined> {
    const defaults = prompt.paramDefaults;
    for (let i = 0; i < prompt.params.length; i += 1) {
      const name = prompt.params[i]!;
      const absent = i >= argValues.length || absentArgs.has(i);
      if (!absent) {
        childVars.set(name, argValues[i]!);
        continue;
      }
      const d = defaults?.[name];
      if (d !== undefined) {
        const resolvedDefault = await this.resolveCoalesceDefault({ ...defaultScope, vars: childVars }, d);
        if (!resolvedDefault.ok) return resolvedDefault.result;
        childVars.set(name, resolvedDefault.value);
        continue;
      }
      childVars.set(name, "");
    }
    return undefined;
  }

  /** Resolve a prompt's `returns` to schema fields (defensive: compiler validated it). */
  private async resolvePromptInvocation(
    scope: Scope,
    expr: Extract<Expr, { kind: "prompt" }>,
  ): Promise<
    | { ok: true; promptScope: Scope; raw: string; returns?: TypeExpr; useEnv?: NodeJS.ProcessEnv }
    | { ok: false; result: StepResult }
  > {
    if (expr.name === undefined) {
      return { ok: true, promptScope: scope, raw: expr.raw, returns: expr.returns };
    }
    // Nested (def-local) named prompt: its body interpolates the enclosing scope
    // (params/consts) plus its own params; `use` is its own.
    if (!expr.name.includes(".")) {
      const local = scope.locals?.get(expr.name);
      if (local?.kind === "prompt") {
        const prompt = local.prompt;
        const absentArgs = new Set<number>();
        const argValues = await this.resolveArgs(scope, expr.args, absentArgs);
        if (!Array.isArray(argValues)) return { ok: false, result: argValues };
        // The body reads the scope at the `prompt` line, not the caller's (lexical scope).
        const declScope = scope.closures?.get(expr.name) ?? scope;
        const childVars = new Map(declScope.vars);
        const bindErr = await this.bindPromptParams(prompt, argValues, absentArgs, childVars, {
          filePath: declScope.filePath,
          vars: childVars,
          env: declScope.env,
          records: declScope.records,
        });
        if (bindErr) return { ok: false, result: bindErr };
        // Clone handles (not share via spread) so the body's force of an
        // enclosing handle var does not mutate the declaration-site binding.
        const promptScope: Scope = { ...scope, vars: childVars, handles: cloneHandles(declScope), ...typedWithout(declScope, prompt.params) };
        return {
          ok: true,
          promptScope,
          raw: prompt.raw,
          returns: prompt.returns,
          useEnv: this.buildPromptUseEnv(prompt.use),
        };
      }
    }
    const resolved = resolvePromptRef(this.graph, scope.filePath, expr.name);
    if (!resolved) {
      return { ok: false, result: { status: 1, output: "", error: `Unknown prompt: ${expr.name}` } };
    }
    const absentArgs = new Set<number>();
    const argValues = await this.resolveArgs(scope, expr.args, absentArgs);
    if (!Array.isArray(argValues)) return { ok: false, result: argValues };
    // Definition-site scope: only the prompt's params + its module `const`s are
    // visible in the body (caller locals are not), mirroring a def call.
    const childVars = this.newScopeVars(resolved.filePath, undefined, scope.env);
    const childRecords = moduleConstRecords(this.moduleConsts, resolved.filePath, resolved.prompt.params);
    const bindErr = await this.bindPromptParams(resolved.prompt, argValues, absentArgs, childVars, {
      filePath: resolved.filePath,
      vars: childVars,
      env: scope.env,
      records: childRecords,
    });
    if (bindErr) return { ok: false, result: bindErr };
    // A module named prompt is a definition-site scope: caller locals (and so
    // caller handles and records) are not visible — drop them rather than inherit via spread.
    const promptScope: Scope = { ...scope, filePath: resolved.filePath, vars: childVars, handles: undefined, records: childRecords, scalars: undefined };
    return {
      ok: true,
      promptScope,
      raw: resolved.prompt.raw,
      returns: resolved.prompt.returns,
      useEnv: this.buildPromptUseEnv(resolved.prompt.use),
    };
  }

  /**
   * Copy a prompt capture (and its typed `${name}_field` exports) from a
   * def-site child scope back into the caller scope so downstream steps resolve
   * the binding.
   */
  private copyCaptureAcross(from: Scope, to: Scope, captureName: string): void {
    const record = from.records?.get(captureName);
    if (record !== undefined) bindValue(to, captureName, record);
    else {
      const value = from.vars.get(captureName);
      if (value !== undefined) bindText(to, captureName, value);
    }
    const prefix = `${captureName}_`;
    for (const [k, v] of from.vars) {
      if (k.startsWith(prefix)) to.vars.set(k, v);
    }
  }

  /**
   * Host keys a named prompt's `use` clause requests, intersected with the
   * operator's `--env` grant, with values from the off-process grant map
   * (`grantValues`). These are injected into the agent subprocess on top of
   * `scrubPromptEnv`.
   */
  private buildPromptUseEnv(useKeys: readonly string[] | undefined): NodeJS.ProcessEnv | undefined {
    if (!useKeys || useKeys.length === 0) return undefined;
    const out: NodeJS.ProcessEnv = {};
    for (const key of useKeys) {
      if (!this.envGrantKeys.has(key)) continue;
      const value = this.grantValues[key];
      if (value !== undefined) out[key] = value;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  /**
   * `prompt x` / `prompt ${x}` (identifier / bare-ref body, raw `"${ident}"`)
   * naming a bound output handle keeps the handle: resolve it to its on-disk
   * capture so the transport streams the bytes instead of slurping a
   * (possibly multi-megabyte) file into a JS string. Mirrors `stdin <handle> ->`.
   * Returns `null` when the body is not a bare handle ref (a plain string, an
   * interpolated `"… ${x} …"`, or a non-handle var) so the caller interpolates
   * normally — that path is a slurp by design. An eager (in-memory) handle value
   * returns as bytes; the file case returns a path for streaming.
   */
  private async resolvePromptHandleSource(
    scope: Scope,
    raw: string,
  ): Promise<
    | { ok: true; source: null }
    | { ok: true; source: { kind: "bytes"; bytes: string } }
    | { ok: true; source: { kind: "file"; path: string } }
    | { ok: false; result: StepResult }
  > {
    const bare = raw.match(BARE_HANDLE_RE);
    if (!bare) return { ok: true, source: null };
    const handleId = scope.handles?.get(bare[1]!);
    if (handleId === undefined) return { ok: true, source: null };
    const r = await this.handles.resolve(handleId);
    if (r.status !== 0) return { ok: false, result: r };
    if (r.returnValue !== undefined) return { ok: true, source: { kind: "bytes", bytes: r.returnValue } };
    if (r.valueFile) return { ok: true, source: { kind: "file", path: r.valueFile } };
    return { ok: true, source: { kind: "bytes", bytes: (r.output ?? "").trim() } };
  }

  private async runPromptStep(
    scope: Scope,
    raw: string,
    returns: TypeExpr | undefined,
    captureName: string | undefined,
    io: StepIO | undefined,
    useEnv?: NodeJS.ProcessEnv,
  ): Promise<{ ok: true; output: string } | { ok: false; result: StepResult; output: string }> {
    // Resolve the `returns` type to schema fields against the prompt's own
    // module; the compiler already validated it.
    const schemaRes = resolveReturnsSchema(returns, scope.filePath, (this._typeWorld ??= buildTypeWorld(this.graph.modules)));
    if (!schemaRes.ok) return { ok: false, result: { status: 1, output: "", error: schemaRes.error }, output: "" };
    const promptConfig = resolvePromptConfig(scope.env, this.resolveConfigAgentModel(scope, scope.filePath));
    const backend = promptConfig.backend;
    const stepName = resolvePromptStepName(promptConfig);
    const modelRes = resolveModel(promptConfig);
    const handleRes = await this.resolvePromptHandleSource(scope, raw);
    if (!handleRes.ok) return { ok: false, result: handleRes.result, output: "" };
    // A file-sourced handle streams into the backend and is never slurped here —
    // except for the cursor-agent backend, which delivers the body on argv and
    // so must materialize it like any argv value (interpolated below). An eager
    // (in-memory) handle value and every other body interpolate to a string.
    const fileSource =
      handleRes.source?.kind === "file" && promptBodyOffArgv(promptConfig) ? handleRes.source : undefined;
    let promptText: string;
    if (handleRes.source?.kind === "bytes") {
      promptText = handleRes.source.bytes;
    } else if (fileSource) {
      promptText = "";
    } else {
      const promptIr = await this.interpolateWithCaptures(literalText(raw), scope);
      if (!promptIr.ok) return { ok: false, result: promptIr.result, output: "" };
      promptText = promptIr.value;
    }
    const schemaFields: SchemaField[] | undefined = schemaRes.fields;
    let schemaSuffix = "";
    if (schemaFields !== undefined) {
      schemaSuffix = describeSchema(schemaFields);
      // A file source appends the schema after the streamed bytes (see
      // `promptSource.suffix`); every other body appends to the string here.
      if (!fileSource) promptText += schemaSuffix;
    }
    const promptSource: PromptSource | undefined = fileSource
      ? { open: () => createReadStream(fileSource.path), suffix: schemaSuffix }
      : undefined;
    const delaysRes = this.getPromptRetryDelays();
    if (!delaysRes.ok) {
      this.emitter.emitLog("LOGERR", `prompt retry config invalid: ${delaysRes.error}`);
      return { ok: false, result: { status: 1, output: "", error: delaysRes.error }, output: "" };
    }
    const delays = delaysRes.delays;
    const totalAttempts = delays.length + 1;

    let lastOutput = "";
    let lastResult: StepResult = { status: 1, output: "", error: "prompt failed" };
    let lastFinal = "";
    // When the last attempt's answer came from a test mock, the source line of
    // its `mock prompt` step; used to prefix a returns-check failure so a mock
    // that drifts from the real shape points back at where it was written.
    let lastMockLine: number | undefined;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      if (this.abortController.signal.aborted) {
        this.emitter.emitLog(
          "LOGERR",
          `prompt aborted before attempt ${attempt}/${totalAttempts} (${backend}); retries halted`,
        );
        return {
          ok: false,
          result: { status: lastResult.status || 1, output: "", error: "prompt retry aborted" },
          output: lastOutput,
        };
      }
      const stepModel = modelForStepEvent(modelRes);
      const promptStep = this.emitter.emitPromptStepStart(stepName, stepModel, scope.vars, raw);
      // Redact before the cut (see `emitPromptEvent`/`redactFilePreview`): a file body
      // is read bounded + redacted here; an in-memory body is redacted by the emitter.
      this.emitter.emitPromptEvent("PROMPT_START", {
        backend,
        model: modelRes.model || undefined,
        model_reason: modelRes.reason,
        preview: fileSource ? this.emitter.redactFilePreview(fileSource.path, PROMPT_PREVIEW_LIMIT) : promptText,
      });
      const out = new PassThrough();
      const chunks: string[] = [];
      const err = new PassThrough();
      const errChunks: string[] = [];
      const idleWarn = createStepIdleOutputWarn(this.emitter, "prompt", stepName, scope.env);
      try {
        out.on("data", (d) => {
          const chunk = String(d);
          chunks.push(chunk);
          appendFileSync(promptStep.outFile, chunk);
          io?.appendOut(chunk);
          if (chunk.length > 0) idleWarn?.bump();
        });
        err.on("data", (d) => {
          const chunk = String(d);
          errChunks.push(chunk);
          io?.appendErr(chunk);
          if (chunk.length > 0) idleWarn?.bump();
        });
        const result = await executePrompt(
          promptText,
          promptConfig,
          out,
          scope.env,
          err,
          useEnv,
          promptSource,
          this.abortController.signal,
        );
        const promptErr = errChunks.join("");
        this.emitter.emitPromptStepEnd(promptStep, result.status, chunks.join(""), promptErr);
        this.emitter.emitPromptEvent("PROMPT_END", {
          backend,
          model: modelRes.model || undefined,
          model_reason: modelRes.reason,
          status: result.status,
        });
        lastOutput = chunks.join("");
        lastFinal = result.final;
        lastMockLine = result.mockLine;
        lastResult = { status: result.status, output: "", error: promptErr.trim() || "prompt failed" };
        if (result.status === 0) break;
        // Transport failure path: log + (sleep + retry) or terminate.
        const errSummary = summarizeError(lastResult.error ?? "");
        if (attempt >= totalAttempts) {
          this.emitter.emitLog(
            "LOGERR",
            `prompt attempt ${attempt}/${totalAttempts} failed (${backend}): ${errSummary}; retries exhausted, failing step`,
          );
          return { ok: false, result: lastResult, output: lastOutput };
        }
        const nextDelayMs = delays[attempt - 1]!;
        const nextDelayLabel = formatRetryDelay(nextDelayMs);
        this.emitter.emitLog(
          "LOGERR",
          `prompt attempt ${attempt}/${totalAttempts} failed (${backend}): ${errSummary}; retrying in ${nextDelayLabel}`,
        );
        try {
          await this.sleep(nextDelayMs, this.abortController.signal);
        } catch (sleepErr) {
          if (isPromptRetryAbortError(sleepErr) || this.abortController.signal.aborted) {
            this.emitter.emitLog(
              "LOGERR",
              `prompt retry aborted during backoff after attempt ${attempt}/${totalAttempts} (${backend}); retries halted`,
            );
            return {
              ok: false,
              result: { status: lastResult.status || 1, output: "", error: "prompt retry aborted" },
              output: lastOutput,
            };
          }
          throw sleepErr;
        }
      } finally {
        idleWarn?.stop();
      }
    }

    if (schemaFields) {
      // A mocked reply is checked by the same extraction + `checkValue` path as
      // a live one; only the error wording differs, naming the mock's source line.
      const mockPrefix = (m: string): string => lastMockLine === undefined ? m : `mock prompt at line ${lastMockLine}: ${m}`;
      const extracted = extractJson(lastFinal);
      if (extracted.obj === null) {
        // `extractJson` no longer writes the (untrusted) model text to stderr;
        // it returns the diagnostic so we carry it in the step error, where it
        // travels JSON-encoded in `err_content` and stays visible to the user.
        return {
          ok: false,
          result: { status: 1, output: "", error: mockPrefix(extracted.diagnostic) },
          output: lastOutput,
        };
      }
      const recordType: TypeExpr = { kind: "record", fields: schemaFields };
      const checked = checkValue(extracted.obj, recordType);
      if (!checked.ok) {
        return {
          ok: false,
          result: { status: 1, output: "", error: mockPrefix(checked.message) },
          output: lastOutput,
        };
      }
      // The capture binds the parsed, canonical record (walked on each read), not
      // the agent's raw text, so `${r}` / `${r.field}` are stable byte-for-byte.
      if (captureName) {
        const rec = checked.value as { [key: string]: RecordValue };
        bindTypedCapture(scope, captureName, rec, schemaFields);
      }
    } else if (captureName) {
      bindText(scope, captureName, lastFinal);
    }
    return { ok: true, output: lastOutput };
  }

  /** Run a recover/catch body with `failure` bound to the failed step's payload. */
  private async runRecoverBody(
    scope: Scope,
    catchDef: { bindings: { failure: string } } & (
      | { single: StepDef }
      | { block: StepDef[] }
    ),
    failed: StepResult,
  ): Promise<StepResult> {
    const recoverSteps = "single" in catchDef ? [catchDef.single] : catchDef.block;
    // A recover / catch body is its own block scope: copy `locals` (as well as
    // `vars`) so a nested decl inside the body does not leak past it.
    const bodyScope = blockChildScope(scope);
    // Bind the failed step as an OUTPUT HANDLE, not a run-dir path: a status-0
    // handle whose `valueFile` is the failed step's stdout THEN stderr merged
    // into one capture. So `${failure}` / a bare-arg / `if failure` slurps the
    // merged CONTENTS, and `stdin failure -> sink()` streams that file — the
    // author never sees a `.jaiph/runs/…/NNNNNN-*.out` path. A Unix failure that
    // writes only to stderr still yields a non-empty handle without any `2>&1`.
    // The stdout bytes are the failed step's stdout: a leaf script's own
    // capture, or — when a def failed because an inner call failed — the inner
    // stdout propagated up as `valueFile`. The stderr bytes are the failed
    // step's accumulated `.err` capture.
    const stdoutFile = failed.valueFile ?? failed.outFile;
    const mergedFile = this.handles.mergeFailure(this.runDir, stdoutFile, failed.errFile);
    const handleId = this.handles.createResolved(catchDef.bindings.failure, {
      status: 0,
      output: "",
      error: "",
      valueFile: mergedFile,
    });
    this.bindHandle(bodyScope, catchDef.bindings.failure, handleId);
    return this.executeSteps(bodyScope, recoverSteps);
  }

  /**
   * Run one `exec` step body under its failure policy and classify the outcome.
   * `runOnce` executes the body once (a call, inline script, or pipeline, with
   * any stdin source already bound); the policy applies the step's `recover`
   * retry loop, its one-shot `catch`, or neither. Written once and shared by the
   * synchronous call / inline-script / pipeline sites and the async-branch site,
   * which differ only in how they run the body and consume the outcome.
   *
   *  - `value`:     the body (or a recover retry) succeeded — `result` is it.
   *  - `swallowed`: `catch` absorbed the failure without returning — the step is
   *                 skipped with no capture; `result` carries the original failed
   *                 output/error as status 0 (for the async join's bookkeeping).
   *  - `terminal`:  stop the body — an exhausted recover, a recover/catch body
   *                 that itself failed, or a `return` out of the clause; `result`
   *                 propagates up.
   */
  private async runWithFailurePolicy(
    step: Extract<StepDef, { type: "exec" }>,
    scope: Scope,
    runOnce: () => Promise<StepResult>,
  ): Promise<ExecOutcome> {
    if (step.recover) {
      const limit = this.resolveRecoverLimit(scope.filePath);
      let lastResult = await runOnce();
      let attempt = 1;
      while (lastResult.status !== 0 && attempt <= limit) {
        const rr = await this.runRecoverBody(scope, step.recover, lastResult);
        if (rr.status !== 0 || this.stepReturned(rr)) return { kind: "terminal", result: rr };
        lastResult = await runOnce();
        attempt += 1;
      }
      return lastResult.status === 0
        ? { kind: "value", result: lastResult }
        : { kind: "terminal", result: lastResult };
    }
    const result = await runOnce();
    if (result.status === 0) return { kind: "value", result };
    if (!step.catch) return { kind: "terminal", result };
    const rr = await this.runRecoverBody(scope, step.catch, result);
    if (rr.status !== 0) return { kind: "terminal", result: rr };
    if (this.stepReturned(rr)) return { kind: "terminal", result: { ...rr, recoverReturn: true } };
    return { kind: "swallowed", result: { status: 0, output: result.output, error: result.error } };
  }

  /**
   * Consume a synchronous `runWithFailurePolicy` outcome: capture the value,
   * skip a swallowed `catch`, or return the StepResult to propagate for a
   * terminal outcome (the caller wraps it with the accumulated output). Returns
   * null to continue to the next step.
   */
  private applyExecOutcome(
    step: Extract<StepDef, { type: "exec" }>,
    scope: Scope,
    outcome: ExecOutcome,
  ): StepResult | null {
    if (outcome.kind === "terminal") return outcome.result;
    if (outcome.kind === "value" && step.captureName) {
      // A typed script (e.g. the final stage of `stdin x -> load()`) carries a
      // record; bind it into `records` so dot access reads the parsed value.
      this.bindCapture(scope, step.captureName, outcome.result.returnRecord, forceValue(outcome.result));
    }
    return null;
  }

  /** The flattened named-type view of the module graph, built lazily and cached. */
  private typeWorld(): TypeWorld {
    return (this._typeWorld ??= buildTypeWorld(this.graph.modules));
  }

  /**
   * Run an emitted `script` file as a managed subprocess. Thin seam over
   * `runScriptProcess` (`script-process.ts`): the module owns interpreter
   * resolution, the stdout tee, single-settle, idle-kill, and spawn-failure
   * mapping; the runtime supplies the scripts dir (`JAIPH_SCRIPTS`) and the cwd
   * fallback (the owning module's path, resolved to the workspace root).
   */
  private executeScript(
    filePath: string,
    scriptName: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    io?: StepIO,
    stdin?: StdinSource,
    onSpawn?: (stdout: Readable | undefined) => void,
  ): Promise<StepResult> {
    return runScriptProcess({
      scriptsDir: env.JAIPH_SCRIPTS,
      scriptName,
      args,
      env,
      cwdFallback: filePath,
      io,
      stdin,
      onSpawn,
    });
  }

  private async executeInlineScript(
    scope: Scope,
    body: string,
    shebang: string | undefined,
    callArgs: Arg[] | string[] | undefined,
    stdin?: StdinSource,
    onSpawn?: (stdout: Readable | undefined) => void,
    endGate?: Promise<unknown>,
  ): Promise<StepResult> {
    const resolvedArgs = await this.resolveArgs(scope, callArgs);
    if (!Array.isArray(resolvedArgs)) return resolvedArgs;
    const args = resolvedArgs;
    const scriptName = inlineScriptName(body, shebang);
    // Inline scripts have no `use` clause, so they get the sterile base only.
    const scriptEnv = this.buildScriptSpawnEnv(scope.env, undefined);
    return this.executeManagedStep(
      "script",
      scriptName,
      args,
      async (io) => this.executeScript(scope.filePath, scriptName, args, scriptEnv, io, stdin, onSpawn),
      undefined,
      endGate,
    );
  }

  private newScopeVars(filePath: string, parent?: Map<string, string>, env?: NodeJS.ProcessEnv): Map<string, string> {
    const vars = new Map<string, string>(parent ? Array.from(parent.entries()) : []);
    const node = this.graph.modules.get(filePath);
    if (!node) return vars;
    // A string const may interpolate an earlier record / array const (`"hi ${roster}"`).
    const readRecord = recordPathResolver({ records: this.moduleConsts?.get(filePath) });
    for (const envDecl of node.ast.envDecls ?? []) {
      // A record / array const is a record binding (`moduleConstRecords`), not text:
      // drop an inherited same-named var so the name is bound in one place only.
      if (envDecl.literal !== undefined) vars.delete(envDecl.name);
      else vars.set(envDecl.name, interpolate(envDecl.value, vars, env ?? this.env, undefined, undefined, readRecord));
    }
    return vars;
  }

  /** Build every module's record / array literal consts once per run; an error message on failure. */
  private async prepareModuleConsts(): Promise<string | undefined> {
    if (this.moduleConsts !== undefined) return undefined;
    const built = await buildModuleConsts(this.graph.modules, (filePath, records, literal) =>
      this.buildLiteralValue({ filePath, vars: this.newScopeVars(filePath, undefined, this.env), records, env: this.env }, literal, undefined),
    );
    if (!built.ok) return built.error;
    this.moduleConsts = built.consts;
    return undefined;
  }

  private resolveConfigAgentModel(scope: Scope, filePath: string): string | undefined {
    const defCtxStack = this.getDefCtxStack();
    const ctx = defCtxStack[defCtxStack.length - 1];
    const moduleMeta = this.graph.modules.get(filePath)?.ast.metadata;
    const defMeta = ctx?.defMeta;
    const layered: DefMetadata = {};
    if (moduleMeta?.agent?.model !== undefined) {
      layered.agent = { model: moduleMeta.agent.model };
    }
    if (defMeta?.agent?.model !== undefined) {
      (layered.agent ??= {}).model = defMeta.agent.model;
    }
    if (layered.agent?.model === undefined) return undefined;
    return interpolateDefMetadata(layered, scope.vars, scope.env, defMeta?.agent?.model !== undefined ? this.configRefReader(scope) : undefined).agent?.model;
  }

  /** Def-level config reference reader: a present value's text, `undefined` when absent. */
  private configRefReader(scope: Scope): ConfigRefReader {
    return (path) => {
      const p = this.readOptionalSource(scope, path);
      if (!p.present) return undefined;
      return p.record !== undefined ? canonicalText(p.record) : (p.text ?? "");
    };
  }

  /**
   * The audit-chain key and the journal path must never reach a script (or,
   * via this scoped env, a prompt-agent) subprocess: without the key the
   * audited workflow cannot forge a run_summary.jsonl chain that verifies,
   * and without the path it is not even handed the file to overwrite
   * (finding H-3). Deletes in place on the caller's fresh copy. The journal
   * path stays on `this.env` (the trusted kernel writes the journal and
   * `appendRunSummaryLine` reads the path from `process.env`). The chain key
   * is held off `this.env` entirely — it arrives off-process and lives only in
   * the emitter's in-memory env — so this delete of `CHAIN_KEY_ENV` is defense
   * in depth against an in-process caller that still sets it on `this.env`.
   */
  private scrubKernelKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    delete env[CHAIN_KEY_ENV];
    delete env.JAIPH_RUN_SUMMARY_FILE;
    return env;
  }

  /** Sterile script subprocess env (see `buildScriptEnv` in env-allowlist.ts). */
  private buildScriptSpawnEnv(
    scopeEnv: NodeJS.ProcessEnv,
    useKeys: readonly string[] | undefined,
  ): NodeJS.ProcessEnv {
    return buildScriptEnv(scopeEnv, useKeys, this.envGrantKeys, this.grantValues);
  }

  private resolveRecoverLimit(filePath: string): number {
    const defCtxStack = this.getDefCtxStack();
    const activeWorkflowMeta = defCtxStack[defCtxStack.length - 1]?.defMeta;
    if (activeWorkflowMeta?.run?.recoverLimit !== undefined) {
      return activeWorkflowMeta.run.recoverLimit;
    }
    const moduleMeta = this.graph.modules.get(filePath)?.ast.metadata;
    return moduleMeta?.run?.recoverLimit ?? 10;
  }

  /** The `run.max_async` concurrency cap (def > module > default 8), read once per run. */
  private resolveMaxAsync(filePath: string): number {
    const defCtxStack = this.getDefCtxStack();
    const fromDef = defCtxStack[defCtxStack.length - 1]?.defMeta?.run?.maxAsync;
    const fromModule = this.graph.modules.get(filePath)?.ast.metadata?.run?.maxAsync;
    const n = fromDef ?? fromModule ?? 8;
    return n >= 1 ? Math.floor(n) : 8;
  }

  /**
   * Run `fn` under the shared `async` concurrency gate. The caller has already
   * created its branch promise in input order; this blocks until a slot is free
   * (FIFO, so waiters start in input order), caps concurrency at `run.max_async`,
   * and transfers a freed slot straight to the next waiter.
   */
  private async withAsyncSlot<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
    const slots = (this.asyncSlots ??= { max: this.resolveMaxAsync(filePath), active: 0, waiters: [] });
    if (slots.active < slots.max) slots.active += 1;
    else await new Promise<void>((resolve) => slots.waiters.push(resolve));
    try {
      return await fn();
    } finally {
      const next = slots.waiters.shift();
      if (next) next();
      else slots.active -= 1;
    }
  }

  private async executeManagedStep(
    kind: "def" | "script",
    name: string,
    args: string[],
    fn: (io: StepIO) => Promise<StepResult>,
    declaredParamNames?: string[],
    // Ordering gate for a pipeline stage: resolves once the upstream stage has
    // emitted its own STEP_END. A stage's work still runs concurrently (its own
    // process spawns and streams in `fn`); only this stage's STEP_END emit waits
    // on it, so the progress tree reports completions in pipeline order even
    // though child `close` events race across platforms.
    endGate?: Promise<unknown>,
  ): Promise<StepResult> {
    const seq = this.emitter.allocStepSeq();
    // An `async` literal field may override the display name with its field path;
    // consume it here and clear it before `fn` so only this step is relabelled.
    const stepName = this.stepLabelOverride.getStore() ?? name;
    const safe = sanitizeName(`${kind}__${stepName}`);
    const outFile = join(this.runDir, `${String(seq).padStart(6, "0")}-${safe}.out`);
    const errFile = join(this.runDir, `${String(seq).padStart(6, "0")}-${safe}.err`);
    const stack = this.getFrameStack();
    const parentId = stack.length > 0 ? stack[stack.length - 1]!.id : null;
    const id = `${this.runId}:${process.pid}:${seq}`;
    const depth = stack.length;
    if (depth > MAX_RECURSION_DEPTH) {
      return { status: 1, output: "", error: `Maximum recursion depth (${MAX_RECURSION_DEPTH}) exceeded at ${kind} ${stepName}` };
    }
    const frame: Frame = { id, kind, name: stepName };
    stack.push(frame);
    writeFileSync(outFile, "");
    writeFileSync(errFile, "");
    const io: StepIO = {
      appendOut: (chunk: string | Buffer) => {
        if (chunk.length > 0) appendFileSync(outFile, chunk);
      },
      appendErr: (chunk: string | Buffer) => {
        if (chunk.length > 0) appendFileSync(errFile, chunk);
      },
    };
    // Leaf-step idle watchdog: warn periodically while silent, and (default on)
    // terminate the step after a long idle window so a stuck leaf cannot hold
    // the run indefinitely. Only `script` steps drive a subprocess to kill.
    const killController = kind === "script" ? new AbortController() : null;
    const idleWarn = kind === "script"
      ? createStepIdleOutputWarn(this.emitter, kind, stepName, this.env, {
          onIdleKill: killController ? () => killController.abort() : undefined,
        })
      : null;
    const stepIo: StepIO = idleWarn || killController
      ? {
          appendOut: (chunk: string | Buffer) => {
            io.appendOut(chunk);
            if (chunk.length > 0) idleWarn?.bump();
          },
          appendErr: (chunk: string | Buffer) => {
            io.appendErr(chunk);
            if (chunk.length > 0) idleWarn?.bump();
          },
          killSignal: killController?.signal,
        }
      : io;
    this.emitter.emitStep({
      type: "STEP_START",
      func: stepName,
      kind,
      name: stepName,
      ts: nowIso(),
      status: null,
      elapsed_ms: null,
      out_file: outFile,
      err_file: errFile,
      id,
      parent_id: parentId,
      seq,
      depth,
      run_id: this.runId,
      params: buildStepDisplayParamPairs(args, declaredParamNames, { positionalStyle: "argN" }),
    });
    const started = Date.now();
    // `result` must always be defined before the STEP_END emit below: a throw
    // from `fn` (e.g. an unexpected runtime error, or a spawn seam that rejects)
    // is converted to a status-1 failed step here so capture files and STEP_END
    // are still written. Without this the step would leave a dangling STEP_START
    // and the failure would never reach `recover` / `recover_limit`.
    let result: StepResult;
    try {
      // Clear the label override so steps spawned inside this body keep their names.
      result = await this.stepLabelOverride.run(undefined, () => fn(stepIo));
    } catch (err) {
      result = { status: 1, output: "", error: errText(err) };
    } finally {
      idleWarn?.stop();
    }
    const elapsed = Date.now() - started;
    // A streamed leaf already wrote its stdout/stderr to disk chunk-by-chunk
    // (`io.appendOut`/`appendErr`); rewriting from the empty in-memory `output`
    // would erase the capture. Only non-streamed results (defs, mock bodies)
    // persist their in-memory `output` here.
    if (!result.streamed) {
      writeFileSync(outFile, result.output ?? "");
      writeFileSync(errFile, result.error ?? "");
    }
    // Bounded stdout excerpt for the run tree / telemetry. A streamed leaf is read + redacted
    // off disk (at most MAX_EMBED bytes, never a slurp); an in-memory output is redacted whole
    // by `emitStep`. Redaction precedes the cut either way.
    const outContent = result.streamed
      ? this.emitter.redactFilePreview(outFile, MAX_EMBED)
      : (result.output ?? "");
    // Hold this stage's STEP_END until its upstream stage has emitted its own, so
    // pipeline completions render in stage order. `elapsed_ms` above already
    // captured this stage's real duration, so the gate wait never inflates it. An
    // upstream failure still lets us finish (the gate rejection is swallowed).
    if (endGate) {
      try {
        await endGate;
      } catch {
        // upstream stage failed; still emit this stage's STEP_END in order
      }
    }
    this.emitter.emitStep({
      type: "STEP_END",
      func: stepName,
      kind,
      name: stepName,
      ts: nowIso(),
      status: result.status,
      elapsed_ms: elapsed,
      out_file: outFile,
      err_file: errFile,
      id,
      parent_id: parentId,
      seq,
      depth,
      run_id: this.runId,
      params: buildStepDisplayParamPairs(args, declaredParamNames, { positionalStyle: "argN" }),
      out_content: outContent,
      // In memory; `emitStep` redacts before bounding to MAX_EMBED.
      err_content: result.status !== 0 ? (result.error ?? "") : "",
    });
    stack.pop();
    // Stamp the capture paths, and the output-handle byte source (`valueFile`):
    // a leaf script's own stdout capture, or a propagated `return <call>()`
    // handle for a def. A force site reads `valueFile` through `forceValue`; a
    // `catch`/`recover` binds the failed step's `outFile` as a handle.
    const valueFile = result.valueFile ?? (kind === "script" ? outFile : undefined);
    return { ...result, outFile, errFile, ...(valueFile ? { valueFile } : {}) };
  }
}
