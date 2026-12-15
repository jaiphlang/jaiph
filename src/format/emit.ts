import type {
  jaiphModule,
  Def,
  ScriptDef,
  PromptDef,
  ChannelDef,
  EnvDeclDef,
  DefMetadata,
  TopLevelEmitOrder,
} from "../types";
import { createTrivia, encodeQuoted, type Trivia } from "../parser";
import {
  emitComments,
  emitCommentBlock,
  emitFencedScriptBodyLines,
  decodeTripleQuotedInner,
  scriptReturnsClause,
  tn,
} from "./emit-shared";
import { emitSteps } from "./emit-steps";
import { emitTestBlock } from "./emit-test";
import { emitUseClause, emitScriptDecl, emitPromptDecl, emitTypeDecl, renderTypeInline, renderDefParams } from "./emit-decls";

// Module + declaration emitters: the `emitModule` entry point and the top-level
// declaration/config formatters. The step-tree and expression emitters live in
// `emit-steps.ts`, and the small shared helpers in `emit-shared.ts`, so this
// file stays under the analyzability line cap.

export interface EmitOptions {
  indent: number;
}

const DEFAULT_OPTIONS: EmitOptions = { indent: 2 };

function legacyTopLevelOrder(mod: jaiphModule): TopLevelEmitOrder[] {
  const o: TopLevelEmitOrder[] = [];
  if (mod.envDecls) {
    for (let i = 0; i < mod.envDecls.length; i++) o.push({ kind: "env", index: i });
  }
  for (let i = 0; i < mod.scripts.length; i++) o.push({ kind: "script", index: i });
  if (mod.prompts) {
    for (let i = 0; i < mod.prompts.length; i++) o.push({ kind: "prompt", index: i });
  }
  if (mod.types) {
    for (let i = 0; i < mod.types.length; i++) o.push({ kind: "type", index: i });
  }
  for (let i = 0; i < mod.defs.length; i++) o.push({ kind: "def", index: i });
  if (mod.tests) {
    for (let i = 0; i < mod.tests.length; i++) o.push({ kind: "test", index: i });
  }
  return o;
}

function topLevelOrderForEmit(mod: jaiphModule, trivia: Trivia): TopLevelEmitOrder[] {
  const order = trivia.getModule().topLevelOrder;
  if (order && order.length > 0) return order;
  return legacyTopLevelOrder(mod);
}

export function emitModule(
  mod: jaiphModule,
  triviaOrOpts: Trivia | EmitOptions = createTrivia(),
  optsArg?: EmitOptions,
): string {
  let trivia: Trivia;
  let opts: EmitOptions;
  if (triviaOrOpts instanceof Object && "indent" in triviaOrOpts && !("getModule" in triviaOrOpts)) {
    trivia = createTrivia();
    opts = triviaOrOpts as EmitOptions;
  } else {
    trivia = triviaOrOpts as Trivia;
    opts = optsArg ?? DEFAULT_OPTIONS;
  }
  const sections: string[] = [];
  const pad = " ".repeat(opts.indent);
  const modTrivia = trivia.getModule();

  const importLines: string[] = [];
  if (mod.scriptImports) {
    for (const si of mod.scriptImports) {
      const lc = tn(trivia, si).leadingComments;
      if (lc?.length) importLines.push(emitCommentBlock(lc));
      importLines.push(`import script "${si.path}" as ${si.alias}${emitUseClause(si.use)}${scriptReturnsClause(si)}`);
    }
  }
  for (const imp of mod.imports) {
    const lc = tn(trivia, imp).leadingComments;
    if (lc?.length) importLines.push(emitCommentBlock(lc));
    importLines.push(`import "${imp.path}" as ${imp.alias}`);
  }
  if (importLines.length > 0) {
    sections.push(importLines.join("\n"));
  }

  if (mod.metadata) {
    if (modTrivia.configLeadingComments?.length) {
      sections.push(emitCommentBlock(modTrivia.configLeadingComments));
    }
    sections.push(emitConfig(mod.metadata, pad, trivia));
  }

  const channelLines: string[] = [];
  for (const ch of mod.channels) {
    const lc = tn(trivia, ch).leadingComments;
    if (lc?.length) channelLines.push(emitCommentBlock(lc));
    channelLines.push(emitChannel(ch));
  }
  if (channelLines.length > 0) {
    sections.push(channelLines.join("\n"));
  }

  const exportedNames = new Set(mod.exports);

  for (const item of topLevelOrderForEmit(mod, trivia)) {
    if (item.kind === "env") {
      const env = mod.envDecls![item.index];
      const envLines: string[] = [];
      if (env.comments?.length) {
        envLines.push(...emitComments(env.comments));
      }
      if (env.literal !== undefined) {
        // A record / array literal const lays out exactly like a def-level `const`.
        const annotation = env.annotation !== undefined ? { annotation: env.annotation } : {};
        const step = { type: "const" as const, name: env.name, value: env.literal, ...annotation, loc: env.loc };
        envLines.push(...emitSteps([step], pad, "", trivia));
      } else {
        envLines.push(...emitEnvDecl(env));
      }
      sections.push(envLines.join("\n"));
      continue;
    }
    if (item.kind === "script") {
      const s = mod.scripts[item.index];
      sections.push(emitScriptDecl(s, "", pad, exportedNames.has(s.name), trivia).join("\n"));
      continue;
    }
    if (item.kind === "prompt") {
      const p = mod.prompts![item.index];
      sections.push(emitPromptDecl(p, "", pad, exportedNames.has(p.name), trivia).join("\n"));
      continue;
    }
    if (item.kind === "type") {
      const t = mod.types![item.index];
      sections.push(emitTypeDecl(t, "", pad, exportedNames.has(t.name)).join("\n"));
      continue;
    }
    if (item.kind === "def") {
      sections.push(
        emitDef(
          mod.defs[item.index],
          pad,
          exportedNames.has(mod.defs[item.index].name),
          trivia,
        ),
      );
      continue;
    }
    sections.push(emitTestBlock(mod.tests![item.index], pad, trivia));
  }

  if (modTrivia.trailingTopLevelComments?.length) {
    sections.push(emitCommentBlock(modTrivia.trailingTopLevelComments));
  }

  return sections.join("\n\n") + "\n";
}

/**
 * Emit a config string RHS. An unquoted source value (`model`, `${model}`) is
 * written back as the author spelled it; everything else stays a quoted
 * string, so `"${model}"` is never rewritten to bare `model`.
 */
function emitConfigStringRhs(value: string, bareSource?: string): string {
  return bareSource ?? encodeQuoted(value);
}

/**
 * Config keys in canonical emit order, used for the fallback when no original
 * `configBodySequence` is recorded.
 */
const DEFAULT_CONFIG_KEY_ORDER = [
  "agent.model",
  "agent.command",
  "agent.backend",
  "agent.trusted_workspace",
  "agent.cursor_flags",
  "agent.claude_flags",
  "run.debug",
  "run.logs_dir",
  "run.recover_limit",
  "module.name",
  "module.version",
  "module.description",
];

function emitConfigKeyLines(meta: DefMetadata, key: string, pad: string, bareSource?: string): string[] {
  const str = (value: string): string => emitConfigStringRhs(value, bareSource);
  switch (key) {
    case "agent.model":
      if (meta.agent?.model === undefined) return [];
      return [`${pad}agent.model = ${str(meta.agent.model)}`];
    case "agent.command":
      if (meta.agent?.command === undefined) return [];
      return [`${pad}agent.command = ${str(meta.agent.command)}`];
    case "agent.backend":
      if (meta.agent?.backend === undefined) return [];
      return [`${pad}agent.backend = ${str(meta.agent.backend)}`];
    case "agent.trusted_workspace":
      if (meta.agent?.trustedWorkspace === undefined) return [];
      return [`${pad}agent.trusted_workspace = ${str(meta.agent.trustedWorkspace)}`];
    case "agent.cursor_flags":
      if (meta.agent?.cursorFlags === undefined) return [];
      return [`${pad}agent.cursor_flags = ${str(meta.agent.cursorFlags)}`];
    case "agent.claude_flags":
      if (meta.agent?.claudeFlags === undefined) return [];
      return [`${pad}agent.claude_flags = ${str(meta.agent.claudeFlags)}`];
    case "run.debug":
      if (meta.run?.debug === undefined) return [];
      return [`${pad}run.debug = ${meta.run.debug}`];
    case "run.logs_dir":
      if (meta.run?.logsDir === undefined) return [];
      return [`${pad}run.logs_dir = ${str(meta.run.logsDir)}`];
    case "run.recover_limit":
      if (meta.run?.recoverLimit === undefined) return [];
      return [`${pad}run.recover_limit = ${meta.run.recoverLimit}`];
    case "module.name":
      if (meta.module?.name === undefined) return [];
      return [`${pad}module.name = ${str(meta.module.name)}`];
    case "module.version":
      if (meta.module?.version === undefined) return [];
      return [`${pad}module.version = ${str(meta.module.version)}`];
    case "module.description":
      if (meta.module?.description === undefined) return [];
      return [`${pad}module.description = ${str(meta.module.description)}`];
    default:
      return [];
  }
}

function emitConfig(meta: DefMetadata, pad: string, trivia: Trivia): string {
  const lines: string[] = ["config {"];
  const seq = trivia.getNode(meta)?.configBodySequence;
  if (seq?.length) {
    for (const part of seq) {
      if (part.kind === "comment") {
        lines.push(`${pad}${part.text}`);
      } else {
        lines.push(...emitConfigKeyLines(meta, part.key, pad, part.bareSource));
      }
    }
    lines.push("}");
    return lines.join("\n");
  }
  // No recorded body sequence: emit every set key in canonical order. This
  // mirrors emitConfigKeyLines exactly, so the two paths never diverge.
  for (const key of DEFAULT_CONFIG_KEY_ORDER) {
    lines.push(...emitConfigKeyLines(meta, key, pad));
  }
  lines.push("}");
  return lines.join("\n");
}

function emitEnvDecl(env: EnvDeclDef): string[] {
  if (env.value.includes("\n")) {
    const lines = [`const ${env.name} = """`];
    for (const bl of env.value.split("\n")) {
      lines.push(bl);
    }
    lines.push('"""');
    return lines;
  }
  if (env.tripleQuoted) {
    return [`const ${env.name} = """`, ...env.value.split("\n"), '"""'];
  }
  if (env.wasQuoted) {
    // `env.value` is the decoded text; re-encode it as a one-line string.
    return [`const ${env.name} = ${encodeQuoted(env.value)}`];
  }
  if (/^[A-Za-z0-9_./@+#%^&=*:~?-]+$/.test(env.value)) {
    return [`const ${env.name} = ${env.value}`];
  }
  if (/["\\]/.test(env.value)) {
    return [`const ${env.name} = """`, env.value, '"""'];
  }
  return [`const ${env.name} = ${JSON.stringify(env.value)}`];
}

function emitDef(wf: Def, pad: string, exported: boolean, trivia: Trivia): string {
  const lines: string[] = [];
  lines.push(...emitComments(wf.comments));

  const paramStr = `(${renderDefParams(wf)})`;
  const prefix = exported ? "export " : "";
  const ret = wf.returnType !== undefined
    ? `: ${renderTypeInline(wf.returnType)}${wf.returnTypeOptional ? "?" : ""}`
    : "";
  lines.push(`${prefix}def ${wf.name}${paramStr}${ret} {`);

  if (wf.metadata) {
    const configLines = emitConfig(wf.metadata, pad, trivia);
    for (const cl of configLines.split("\n")) {
      lines.push(`${pad}${cl}`);
    }
  }

  lines.push(...emitSteps(wf.steps, pad, pad, trivia));

  lines.push("}");
  return lines.join("\n");
}

function emitChannel(ch: ChannelDef): string {
  const payload = ch.payloadType !== undefined ? `: ${renderTypeInline(ch.payloadType)}` : "";
  if (ch.routes && ch.routes.length > 0) {
    const targets = ch.routes.map((r) => r.value).join(", ");
    return `channel ${ch.name}${payload} -> ${targets}`;
  }
  return `channel ${ch.name}${payload}`;
}
