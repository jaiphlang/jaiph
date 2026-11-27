import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../../parser";
import { assertServeToolNames, deriveTools, toolNameFromFile } from "./mcp-tools";

const FILE = "/ws/deploy-tools.jh";

function mod(source: string) {
  return parsejaiph(source, FILE);
}

// === toolNameFromFile ===

test("toolNameFromFile: strips .jh and sanitizes to [A-Za-z0-9_-]", () => {
  assert.equal(toolNameFromFile("/ws/deploy-tools.jh"), "deploy-tools");
  assert.equal(toolNameFromFile("/ws/my flow!.jh"), "my_flow_");
});

test("toolNameFromFile: truncates the slug to 128 characters", () => {
  const long = `/ws/${"a".repeat(200)}.jh`;
  assert.equal(toolNameFromFile(long).length, 128);
});

// === deriveTools: exposure rules ===

test("deriveTools: zero exports exposes no tools and warns", () => {
  const m = mod(
    [
      "def build(target) {",
      "  log target",
      "}",
      "def lint() {",
      '  log "lint"',
      "}",
    ].join("\n"),
  );
  const { tools, warnings } = deriveTools(m, FILE);
  assert.deepEqual(tools, []);
  assert.ok(warnings.some((w) => w.includes("no exported defs")));
});

test("deriveTools: export def narrows exposure to exported ones", () => {
  const m = mod(
    [
      "export def build(target) {",
      "  log target",
      "}",
      "def helper() {",
      '  log "internal"',
      "}",
    ].join("\n"),
  );
  const { tools } = deriveTools(m, FILE);
  assert.deepEqual(tools.map((t) => t.name), ["build"]);
});

test("deriveTools: an exported route handler is a tool; unexported helpers are not", () => {
  const m = mod(
    [
      "channel alerts -> on_alert",
      "export def on_alert(message, chan, sender) {",
      "  log message",
      "}",
      "def helper() {",
      '  log "internal"',
      "}",
    ].join("\n"),
  );
  const { tools } = deriveTools(m, FILE);
  assert.deepEqual(tools.map((t) => t.name), ["on_alert"]);
});

test("deriveTools: lone export def main is exposed under the file basename", () => {
  const m = mod(["export def main(task) {", "  log task", "}"].join("\n"));
  const { tools } = deriveTools(m, FILE);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "deploy-tools");
  assert.equal(tools[0].def, "main");
});

test("deriveTools: main is skipped (with warning) when other exports exist", () => {
  const m = mod(
    [
      "export def main() {",
      '  log "entry"',
      "}",
      "export def build() {",
      '  log "build"',
      "}",
    ].join("\n"),
  );
  const { tools, warnings } = deriveTools(m, FILE);
  assert.deepEqual(tools.map((t) => t.name), ["build"]);
  assert.ok(warnings.some((w) => w.includes('"main"')));
});

// === deriveTools: descriptions and schema ===

test("deriveTools: description comes from leading # comments, shebang dropped", () => {
  const m = mod(
    [
      "#!/usr/bin/env jaiph",
      "# Builds the target and runs the smoke suite.",
      "# Retries flaky steps once.",
      "export def build(target) {",
      "  log target",
      "}",
    ].join("\n"),
  );
  const { tools } = deriveTools(m, FILE);
  assert.equal(tools[0].description, "Builds the target and runs the smoke suite.\nRetries flaky steps once.");
});

test("deriveTools: fallback description names the def and file", () => {
  const m = mod(["export def build() {", '  log "x"', "}"].join("\n"));
  const { tools } = deriveTools(m, FILE);
  assert.match(tools[0].description, /"build"/);
  assert.match(tools[0].description, /deploy-tools\.jh/);
});

test("deriveTools: params map to required string properties", () => {
  const m = mod(["export def build(target, mode) {", "  log target", "}"].join("\n"));
  const { tools } = deriveTools(m, FILE);
  assert.deepEqual(tools[0].inputSchema, {
    type: "object",
    properties: { target: { type: "string" }, mode: { type: "string" } },
    required: ["target", "mode"],
    additionalProperties: false,
  });
});

test("deriveTools: zero params produce an object schema without required", () => {
  const m = mod(["export def build() {", '  log "x"', "}"].join("\n"));
  const { tools } = deriveTools(m, FILE);
  assert.deepEqual(tools[0].inputSchema, {
    type: "object",
    properties: {},
    additionalProperties: false,
  });
});

// === deriveTools: per-parameter descriptions from # name: text lines ===

test("deriveTools: # param: lines become param descriptions; a non-param : line stays in the description", () => {
  const m = mod(
    [
      "# Deploys the service.",
      "# target: the deploy target (staging or prod)",
      "# mode: fast or safe",
      "# other: not a parameter, stays in the description",
      "export def deploy(target, mode) {",
      "  log target",
      "}",
    ].join("\n"),
  );
  const { tools } = deriveTools(m, FILE);
  assert.equal(tools[0].inputSchema.properties.target.description, "the deploy target (staging or prod)");
  assert.equal(tools[0].inputSchema.properties.mode.description, "fast or safe");
  // The two # param: lines are removed; the # other: line names no parameter, so it stays.
  assert.equal(tools[0].description, "Deploys the service.\nother: not a parameter, stays in the description");
});

test("deriveTools: an undescribed parameter keeps a bare string schema", () => {
  const m = mod(
    [
      "# Builds.",
      "# target: what to build",
      "export def build(target, mode) {",
      "  log target",
      "}",
    ].join("\n"),
  );
  const { tools } = deriveTools(m, FILE);
  assert.deepEqual(tools[0].inputSchema.properties.target, { type: "string", description: "what to build" });
  assert.deepEqual(tools[0].inputSchema.properties.mode, { type: "string" });
});

// === deriveTools: startup warnings for undocumented defs and params ===

test("deriveTools: warns once for an undocumented def and once per undescribed parameter", () => {
  const m = mod(["export def build(target) {", "  log target", "}"].join("\n"));
  const { warnings } = deriveTools(m, FILE);
  const descWarnings = warnings.filter((w) => w.includes('def "build"') && w.includes("no description comment"));
  assert.equal(descWarnings.length, 1, "exactly one no-description warning for the def");
  assert.ok(
    warnings.some((w) => w.includes('def "build" parameter "target"') && w.includes("no description")),
    "one warning for the undescribed parameter",
  );
});

test("deriveTools: a fully documented def produces no description or parameter warnings", () => {
  const m = mod(
    [
      "# Builds the target.",
      "# target: what to build",
      "export def build(target) {",
      "  log target",
      "}",
    ].join("\n"),
  );
  const { warnings } = deriveTools(m, FILE);
  assert.deepEqual(warnings, []);
});

// === assertServeToolNames: reserved-route collisions ===

test("assertServeToolNames rejects a def whose REST name collides with a reserved route, naming both", () => {
  const m = mod(["export def runs() {", '  log "x"', "}"].join("\n"));
  const { tools } = deriveTools(m, FILE);
  assert.throws(
    () => assertServeToolNames(tools),
    (err: Error) => err.message.includes('"runs"') && err.message.includes("/runs"),
  );
});

test("assertServeToolNames rejects each reserved route name", () => {
  for (const name of ["runs", "defs", "mcp", "healthz", "docs", "openapi.json"]) {
    assert.throws(
      () =>
        assertServeToolNames([
          { name, def: name, description: "", params: [], inputSchema: { type: "object", properties: {}, additionalProperties: false } },
        ]),
      /reserved jaiph serve route/,
      `"${name}" is reserved`,
    );
  }
});

test("assertServeToolNames accepts ordinary def names", () => {
  const m = mod(["export def deploy() {", '  log "x"', "}", "export def greet(name) {", "  log name", "}"].join("\n"));
  const { tools } = deriveTools(m, FILE);
  assert.doesNotThrow(() => assertServeToolNames(tools));
});
