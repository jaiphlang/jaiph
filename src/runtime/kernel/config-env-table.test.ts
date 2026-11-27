import test from "node:test";
import assert from "node:assert/strict";
import {
  CONFIG_ENV_TABLE,
  readMetaPath,
  applyMetadataScope,
} from "./config-env-table";
import type { DefMetadata } from "../../types";

// ---------------------------------------------------------------------------
// The table itself
// ---------------------------------------------------------------------------

test("CONFIG_ENV_TABLE: maps each in-file config key to its JAIPH_* env var", () => {
  assert.deepEqual(CONFIG_ENV_TABLE, [
    { metaPath: "agent.command", envKey: "JAIPH_AGENT_COMMAND", entryOnly: true },
    { metaPath: "agent.backend", envKey: "JAIPH_AGENT_BACKEND", entryOnly: true },
    { metaPath: "agent.trustedWorkspace", envKey: "JAIPH_AGENT_TRUSTED_WORKSPACE", entryOnly: true },
    { metaPath: "agent.cursorFlags", envKey: "JAIPH_AGENT_CURSOR_FLAGS", entryOnly: true },
    { metaPath: "agent.claudeFlags", envKey: "JAIPH_AGENT_CLAUDE_FLAGS", entryOnly: true },
    { metaPath: "run.logsDir", envKey: "JAIPH_RUNS_DIR", entryOnly: true },
    { metaPath: "run.debug", envKey: "JAIPH_DEBUG", entryOnly: false },
  ]);
});

// ---------------------------------------------------------------------------
// readMetaPath
// ---------------------------------------------------------------------------

test("readMetaPath: reads string and boolean leaves, undefined for absent/non-leaf", () => {
  const meta: DefMetadata = { agent: { command: "cmd" }, run: { debug: false, recoverLimit: 3 } };
  assert.equal(readMetaPath(meta, "agent.command"), "cmd");
  assert.equal(readMetaPath(meta, "run.debug"), false);
  assert.equal(readMetaPath(meta, "agent.backend"), undefined, "absent key");
  assert.equal(readMetaPath(meta, "run.recoverLimit"), undefined, "a number is not an env-mapped leaf");
  assert.equal(readMetaPath(undefined, "agent.command"), undefined);
});

// ---------------------------------------------------------------------------
// applyMetadataScope: per-key, across locked / unlocked / entry / imported
// ---------------------------------------------------------------------------

// For each env-mapped key: the metadata that sets it, and the string the scope
// should carry once applied. `run.debug` renders a boolean to "true"/"false".
const CASES: Array<{ envKey: string; meta: DefMetadata; expected: string; entryOnly: boolean }> = [
  { envKey: "JAIPH_AGENT_COMMAND", meta: { agent: { command: "custom-cmd" } }, expected: "custom-cmd", entryOnly: true },
  { envKey: "JAIPH_AGENT_BACKEND", meta: { agent: { backend: "claude" } }, expected: "claude", entryOnly: true },
  { envKey: "JAIPH_AGENT_TRUSTED_WORKSPACE", meta: { agent: { trustedWorkspace: "/trust" } }, expected: "/trust", entryOnly: true },
  { envKey: "JAIPH_AGENT_CURSOR_FLAGS", meta: { agent: { cursorFlags: "--cf" } }, expected: "--cf", entryOnly: true },
  { envKey: "JAIPH_AGENT_CLAUDE_FLAGS", meta: { agent: { claudeFlags: "--clf" } }, expected: "--clf", entryOnly: true },
  { envKey: "JAIPH_RUNS_DIR", meta: { run: { logsDir: "/logs" } }, expected: "/logs", entryOnly: true },
  { envKey: "JAIPH_DEBUG", meta: { run: { debug: true } }, expected: "true", entryOnly: false },
];

for (const c of CASES) {
  test(`applyMetadataScope: ${c.envKey} applies from the entry module`, () => {
    const next = applyMetadataScope({}, c.meta, undefined, undefined, true);
    assert.equal(next[c.envKey], c.expected);
  });

  test(`applyMetadataScope: ${c.envKey} with ${c.envKey}_LOCKED=1 is not overridden`, () => {
    const next = applyMetadataScope({ [`${c.envKey}_LOCKED`]: "1" }, c.meta, undefined, undefined, true);
    assert.equal(next[c.envKey], undefined, "a locked key keeps the parent (unset) value");
  });

  test(`applyMetadataScope: ${c.envKey} from an imported module (no unlock) ${c.entryOnly ? "is blocked" : "still applies"}`, () => {
    const next = applyMetadataScope({}, c.meta, undefined, undefined, false);
    if (c.entryOnly) {
      assert.equal(next[c.envKey], undefined, "entry-only key is blocked for an imported module");
    } else {
      assert.equal(next[c.envKey], c.expected, "non-entry-only key (debug) applies from any module");
    }
  });

  test(`applyMetadataScope: ${c.envKey} from an imported module applies with ${c.envKey}_IMPORT_UNLOCK=1`, () => {
    const next = applyMetadataScope({ [`${c.envKey}_IMPORT_UNLOCK`]: "1" }, c.meta, undefined, undefined, false);
    assert.equal(next[c.envKey], c.expected);
  });
}

test("applyMetadataScope: run.debug=false renders the literal \"false\"", () => {
  const next = applyMetadataScope({}, { run: { debug: false } }, undefined, undefined, true);
  assert.equal(next.JAIPH_DEBUG, "false");
});

test("applyMetadataScope: an import unlock does not override a locked key", () => {
  const next = applyMetadataScope(
    { JAIPH_AGENT_COMMAND_LOCKED: "1", JAIPH_AGENT_COMMAND_IMPORT_UNLOCK: "1" },
    { agent: { command: "custom-cmd" } },
    undefined,
    undefined,
    false,
  );
  assert.equal(next.JAIPH_AGENT_COMMAND, undefined, "LOCKED wins over IMPORT_UNLOCK");
});

test("applyMetadataScope: the def metadata layers over the module metadata", () => {
  const next = applyMetadataScope(
    {},
    { agent: { command: "module-cmd" } },
    { agent: { command: "def-cmd" } },
    undefined,
    true,
  );
  assert.equal(next.JAIPH_AGENT_COMMAND, "def-cmd", "def metadata is applied last and wins");
});

test("applyMetadataScope: ${var} references in metadata are interpolated from vars", () => {
  const next = applyMetadataScope(
    {},
    { agent: { command: "${tool}" } },
    undefined,
    new Map([["tool", "resolved-cmd"]]),
    true,
  );
  assert.equal(next.JAIPH_AGENT_COMMAND, "resolved-cmd");
});

test("applyMetadataScope: an unset key is left untouched (parent value preserved)", () => {
  const next = applyMetadataScope({ JAIPH_AGENT_BACKEND: "cursor" }, { agent: { command: "c" } }, undefined, undefined, true);
  assert.equal(next.JAIPH_AGENT_BACKEND, "cursor", "keys the metadata does not set are preserved from the parent");
  assert.equal(next.JAIPH_AGENT_COMMAND, "c");
});
