import test from "node:test";
import assert from "node:assert/strict";
import { parseConfigBlock } from "./metadata";
import { parsejaiph } from "../parser";
import { createTrivia } from "./trivia";
import { BodyCursor } from "./body-cursor";

/** The cursor over `lines` and the position of 0-based line `idx`. */
function src(lines: string[], idx: number, filePath = "test.jh"): [BodyCursor, number] {
  return [BodyCursor.of(filePath, lines.join("\n")), lines.slice(0, idx).reduce((n, l) => n + l.length + 1, 0)];
}

test("parseConfigBlock: parses minimal config with one key", () => {
  const lines = [
    "config {",
    '  agent.model = "gpt-4"',
    "}",
  ];
  const { metadata, next } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.model, "gpt-4");
  assert.equal(next, src(lines, 3)[1]);
});

test("parseConfigBlock: parses boolean values", () => {
  const lines = [
    "config {",
    "  run.debug = true",
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.run?.debug, true);
});

test("parseConfigBlock: parses integer values", () => {
  const lines = [
    "config {",
    "  run.recover_limit = 3",
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.run?.recoverLimit, 3);
});

test("parseConfigBlock: run.recover_limit refuses a negative or decimal count", () => {
  for (const v of ["-1", "2.5"]) {
    assert.throws(
      () => parseConfigBlock(...src(["config {", `  run.recover_limit = ${v}`, "}"], 0)),
      /run\.recover_limit must be a non-negative integer/,
      v,
    );
  }
  const { metadata } = parseConfigBlock(...src(["config {", "  run.recover_limit = 0", "}"], 0));
  assert.equal(metadata.run?.recoverLimit, 0);
});

test("parseConfigBlock: fails on unknown config key", () => {
  const lines = [
    "config {",
    '  agent.unknown_key = "value"',
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /unknown config key/,
  );
});

test("parseConfigBlock: fails on removed run.inbox_parallel key", () => {
  const lines = [
    "config {",
    "  run.inbox_parallel = true",
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /unknown config key: run\.inbox_parallel/,
  );
});

test("parseConfigBlock: fails on type mismatch (string where boolean expected)", () => {
  const lines = [
    "config {",
    '  run.debug = "yes"',
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /run\.debug must be true or false/,
  );
});

test("parseConfigBlock: fails on invalid backend value", () => {
  const lines = [
    "config {",
    '  agent.backend = "openai"',
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /agent\.backend must be "cursor", "claude", or "codex"/,
  );
});

test("parseConfigBlock: accepts cursor as backend", () => {
  const lines = [
    "config {",
    '  agent.backend = "cursor"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.backend, "cursor");
});

test("parseConfigBlock: accepts claude as backend", () => {
  const lines = [
    "config {",
    '  agent.backend = "claude"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.backend, "claude");
});

test("parseConfigBlock: accepts codex as backend", () => {
  const lines = [
    "config {",
    '  agent.backend = "codex"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.backend, "codex");
});

test("parseConfigBlock: fails on unclosed config block", () => {
  const lines = [
    "config {",
    '  agent.model = "gpt-4"',
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /config block not closed/,
  );
});

test("parseConfigBlock: skips empty lines and comments", () => {
  const lines = [
    "config {",
    "",
    "  # this is a comment",
    '  agent.command = "claude"',
    "",
    "}",
  ];
  const trivia = createTrivia();
  const { metadata } = parseConfigBlock(...src(lines, 0), trivia);
  assert.equal(metadata.agent?.command, "claude");
  assert.deepEqual(trivia.getNode(metadata)?.configBodySequence, [
    { kind: "comment", text: "# this is a comment" },
    { kind: "assign", key: "agent.command" },
  ]);
});

test("parseConfigBlock: fails on line without = separator", () => {
  const lines = [
    "config {",
    "  agent.model",
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /config line must be key = value/,
  );
});

test("parseConfigBlock: fails on bare unquoted string value", () => {
  const lines = [
    "config {",
    "  agent.model = gpt-4",
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /config value must be a quoted string, bare identifier, or true\/false/,
  );
});

test("parseConfigBlock: bare identifier is sugar for interpolated string", () => {
  const lines = [
    "config {",
    "  agent.model = model",
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.model, "${model}");
});

test("parseConfigBlock: quoted string with interpolation is stored literally", () => {
  const lines = [
    "config {",
    '  agent.model = "prefix-${model}-suffix"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.model, "prefix-${model}-suffix");
});

test("parseConfigBlock: interpolated agent.backend is accepted at parse time", () => {
  const lines = [
    "config {",
    "  agent.backend = backend",
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.backend, "${backend}");
});

test("parseConfigBlock: unquoted ${name} is sugar for interpolated string", () => {
  const lines = [
    "config {",
    "  agent.model = ${model}",
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.model, "${model}");
});

test("parseConfigBlock: unquoted ${name.field} is sugar for interpolated string", () => {
  const lines = [
    "config {",
    "  agent.model = ${config.model}",
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.model, "${config.model}");
});

test("parseConfigBlock: rejects unclosed ${name interpolation ref", () => {
  const lines = [
    "config {",
    "  agent.model = ${model",
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /config value must be a quoted string, bare identifier, or true\/false/,
  );
});

test("parseConfigBlock: rejects shell fallback ${model:-x} in bare ref", () => {
  const lines = [
    "config {",
    "  agent.model = ${model:-x}",
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /config value must be a quoted string, bare identifier, or true\/false/,
  );
});

test("parseConfigBlock: \\\" is the only escape; other backslashes stay verbatim", () => {
  const lines = [
    "config {",
    '  agent.cursor_flags = "--re \\d+ --say \\"hi\\""',
    '  run.logs_dir = "C:\\logs"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.cursorFlags, '--re \\d+ --say "hi"');
  assert.equal(metadata.run?.logsDir, "C:\\logs");
});

for (const esc of ["\\n", "\\t", "\\\\"]) {
  test(`parseConfigBlock: removed escape ${esc} is E_PARSE with a migration hint`, () => {
    const lines = ["config {", `  agent.cursor_flags = "a${esc}b"`, "}"];
    assert.throws(
      () => parseConfigBlock(...src(lines, 0)),
      (err: Error) =>
        err.message.includes("E_PARSE") &&
        err.message.includes(`config strings no longer decode ${esc}`) &&
        err.message.includes('use a """ block for multi-line text'),
    );
  });
}

test("parseConfigBlock: string value accepts a trailing comment", () => {
  const lines = [
    "config {",
    '  agent.model = "a"  # c',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.agent?.model, "a");
});

test("parseConfigBlock: rejects trailing content after a string value", () => {
  const lines = [
    "config {",
    '  agent.model = "a" "b"',
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /unexpected content after config value: '"b"'/,
  );
});

test("parseConfigBlock: fails on type mismatch (number where string expected)", () => {
  const lines = [
    "config {",
    "  agent.model = 123",
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /agent\.model must be a string/,
  );
});

// ---------------------------------------------------------------------------
// Module manifest keys (module.name, module.version, module.description)
// ---------------------------------------------------------------------------

test("parseConfigBlock: parses module.name, module.version, module.description", () => {
  const lines = [
    "config {",
    '  module.name = "my-workflow"',
    '  module.version = "1.2.3"',
    '  module.description = "A helpful workflow"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.module?.name, "my-workflow");
  assert.equal(metadata.module?.version, "1.2.3");
  assert.equal(metadata.module?.description, "A helpful workflow");
});

test("parseConfigBlock: module keys are optional (partial set)", () => {
  const lines = [
    "config {",
    '  module.name = "only-name"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.module?.name, "only-name");
  assert.equal(metadata.module?.version, undefined);
  assert.equal(metadata.module?.description, undefined);
});

test("parseConfigBlock: module keys coexist with other config keys", () => {
  const lines = [
    "config {",
    '  module.name = "proj"',
    '  agent.backend = "claude"',
    "}",
  ];
  const { metadata } = parseConfigBlock(...src(lines, 0));
  assert.equal(metadata.module?.name, "proj");
  assert.equal(metadata.agent?.backend, "claude");
});

test("module keys round-trip through formatter", () => {
  const src = [
    'config {',
    '  module.name = "my-tool"',
    '  module.version = "0.1.0"',
    '  module.description = "Does things"',
    '}',
    '',
    'export def main() {',
    '  log "ok"',
    '}',
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.metadata?.module?.name, "my-tool");
  assert.equal(mod.metadata?.module?.version, "0.1.0");
  assert.equal(mod.metadata?.module?.description, "Does things");

  // Verify formatter round-trip produces valid source that re-parses identically
  const { emitModule } = require("../format");
  const emitted = emitModule(mod);
  const reparsed = parsejaiph(emitted, "test.jh");
  assert.equal(reparsed.metadata?.module?.name, "my-tool");
  assert.equal(reparsed.metadata?.module?.version, "0.1.0");
  assert.equal(reparsed.metadata?.module?.description, "Does things");
});

// ---------------------------------------------------------------------------
// Def-level config
// ---------------------------------------------------------------------------

test("workflow config: parses config inside workflow", () => {
  const src = [
    "export def main() {",
    "  config {",
    '    agent.backend = "claude"',
    "  }",
    '  log "hello"',
    "}",
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.defs[0].metadata?.agent?.backend, "claude");
  assert.equal(mod.defs[0].steps.length, 1);
  assert.equal(mod.defs[0].steps[0].type, "say");
});

test("workflow config: allows comments before config", () => {
  const src = [
    "export def main() {",
    "  # a comment",
    "  config {",
    '    agent.model = "gpt-4"',
    "  }",
    '  log "done"',
    "}",
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.defs[0].metadata?.agent?.model, "gpt-4");
});

test("workflow config: rejects duplicate config in same workflow", () => {
  const src = [
    "export def main() {",
    "  config {",
    '    agent.backend = "claude"',
    "  }",
    "  config {",
    '    agent.backend = "cursor"',
    "  }",
    "}",
  ].join("\n");
  assert.throws(
    () => parsejaiph(src, "test.jh"),
    /duplicate config block inside def/,
  );
});

test("workflow config: rejects config after steps", () => {
  const src = [
    "export def main() {",
    '  log "step"',
    "  config {",
    '    agent.backend = "claude"',
    "  }",
    "}",
  ].join("\n");
  assert.throws(
    () => parsejaiph(src, "test.jh"),
    /config block inside def must appear before any steps/,
  );
});

test("workflow config: rejects module.* keys", () => {
  const src = [
    "export def main() {",
    "  config {",
    '    module.name = "nope"',
    "  }",
    "}",
  ].join("\n");
  assert.throws(
    () => parsejaiph(src, "test.jh"),
    /module\.\* keys are not allowed in def-level config/,
  );
});

test("workflow config: rejects unknown runtime.* keys", () => {
  const src = [
    "export def main() {",
    "  config {",
    "    runtime.docker_timeout_seconds = 300",
    "  }",
    "}",
  ].join("\n");
  assert.throws(
    () => parsejaiph(src, "test.jh"),
    /unknown config key: runtime\.docker_timeout_seconds/,
  );
});

// ---------------------------------------------------------------------------
// trusted_envs is removed from the language: scripts request host keys with a
// `use` clause instead (src/parse/scripts.ts), granted by `--env`.
// ---------------------------------------------------------------------------

test("parseConfigBlock: trusted_envs is an unknown config key (removed)", () => {
  const lines = [
    "config {",
    '  trusted_envs = "GITHUB_TOKEN"',
    "}",
  ];
  assert.throws(
    () => parseConfigBlock(...src(lines, 0)),
    /unknown config key: trusted_envs/,
  );
});

test("workflow config: coexists with module-level config", () => {
  const src = [
    "config {",
    '  agent.backend = "cursor"',
    "}",
    "def a() {",
    "  config {",
    '    agent.backend = "claude"',
    "  }",
    '  log "a"',
    "}",
    "def b() {",
    '  log "b"',
    "}",
  ].join("\n");
  const mod = parsejaiph(src, "test.jh");
  assert.equal(mod.metadata?.agent?.backend, "cursor");
  assert.equal(mod.defs[0].metadata?.agent?.backend, "claude");
  assert.equal(mod.defs[1].metadata, undefined);
});
