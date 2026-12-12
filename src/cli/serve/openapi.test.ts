import test from "node:test";
import assert from "node:assert/strict";
import { Validator } from "@seriousme/openapi-schema-validator";
import { parsejaiph } from "../../parser";
import { buildTypeWorld } from "../../type-world";
import { deriveTools, type McpToolSpec } from "../shared/mcp-tools";
import { buildOpenApi } from "./openapi";

const FILE = "/ws/tools.jh";

function toolsFrom(source: string): McpToolSpec[] {
  const ast = parsejaiph(source, FILE);
  const world = buildTypeWorld(new Map([[FILE, { ast, imports: new Map<string, string>() }]]));
  return deriveTools(ast, FILE, world).tools;
}

const SERVER_INFO = { title: "jaiph — tools.jh", version: "9.9.9" };

// An export-narrowing fixture: only `alpha` is exported, so `beta` is not a tool.
const EXPORT_NARROWED = [
  "# Alpha does A.",
  "export def alpha(name) {",
  '  return "a ${name}"',
  "}",
  "",
  "# Beta does B (not exported).",
  "def beta() {",
  '  return "b"',
  "}",
  "",
].join("\n");

test("buildOpenApi produces a document that passes a real OpenAPI 3.1 validator", async () => {
  const doc = buildOpenApi(toolsFrom(EXPORT_NARROWED), SERVER_INFO);
  const validator = new Validator();
  const result = await validator.validate(doc);
  assert.equal(result.valid, true, `OpenAPI validation failed: ${JSON.stringify(result.errors)}`);
  assert.equal(validator.version, "3.1");
});

test("buildOpenApi emits one path per exposed workflow, honoring export narrowing", () => {
  const tools = toolsFrom(EXPORT_NARROWED);
  assert.deepEqual(tools.map((t) => t.name), ["alpha"]);

  const doc = buildOpenApi(tools, SERVER_INFO) as any;
  const reserved = new Set(["/defs", "/runs", "/healthz", "/usage"]);
  const workflowPaths = Object.keys(doc.paths).filter((p) => /^\/[^/]+$/.test(p) && !reserved.has(p));
  assert.deepEqual(workflowPaths, ["/alpha"], "exactly one workflow path; beta is not exposed");
  assert.equal(doc.paths["/beta"], undefined);
  assert.equal(doc.paths["/defs/alpha/runs"], undefined);
  assert.equal(doc.paths["/v1/alpha"], undefined);
});

test("each workflow path carries the exact MCP-derived input schema as its JSON request body", () => {
  const tools = toolsFrom(EXPORT_NARROWED);
  const doc = buildOpenApi(tools, SERVER_INFO) as any;
  const op = doc.paths["/alpha"].post;
  assert.equal(op.operationId, "run_alpha");
  assert.deepEqual(op.requestBody.content["application/json"].schema, tools[0].inputSchema);
  // Bearer security is applied to the workflow operation.
  assert.deepEqual(op.security, [{ bearer: [] }]);
});

test("the document pins info + bearer scheme + run/error component schemas", () => {
  const doc = buildOpenApi(toolsFrom(EXPORT_NARROWED), SERVER_INFO) as any;
  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(doc.info, { title: "jaiph — tools.jh", version: "9.9.9" });
  assert.deepEqual(doc.components.securitySchemes.bearer, { type: "http", scheme: "bearer" });
  assert.ok(doc.components.schemas.Run, "Run schema present");
  assert.ok(doc.components.schemas.Error, "Error schema present");
  // Static run-resource paths are present.
  for (const p of ["/defs", "/runs", "/runs/{id}", "/runs/{id}/cancel", "/healthz"]) {
    assert.ok(doc.paths[p], `path ${p} present`);
  }
  // DELETE /runs/{id} is a bearer-secured operation on the shared run-resource path.
  const del = doc.paths["/runs/{id}"].delete;
  assert.equal(del.operationId, "deleteRun", "the delete-run operation is documented");
  assert.deepEqual(del.security, [{ bearer: [] }]);
  for (const code of ["204", "401", "403", "404", "409"]) {
    assert.ok(del.responses[code], `delete documents a ${code} response`);
  }
});

test("param descriptions from # name: lines flow into the OpenAPI request schema", () => {
  const tools = toolsFrom(
    [
      "# Deploys the service.",
      "# target: the deploy target (staging or prod)",
      "export def deploy(target) {",
      '  return "${target}"',
      "}",
    ].join("\n"),
  );
  const doc = buildOpenApi(tools, SERVER_INFO) as any;
  const schema = doc.paths["/deploy"].post.requestBody.content["application/json"].schema;
  assert.equal(schema.properties.target.description, "the deploy target (staging or prod)");
  // The # target: line is removed from the operation description.
  assert.equal(doc.paths["/deploy"].post.description, "Deploys the service.");
});

test("a defaulted parameter carries a schema default and is left out of the request body's required", () => {
  const tools = toolsFrom(
    [
      "export def greet(name, who: string = \"world\") {",
      '  return "${name}${who}"',
      "}",
    ].join("\n"),
  );
  const doc = buildOpenApi(tools, SERVER_INFO) as any;
  const schema = doc.paths["/greet"].post.requestBody.content["application/json"].schema;
  assert.equal(schema.properties.who.default, "world");
  assert.deepEqual(schema.required, ["name"]);
});

test("buildOpenApi validates for a multi-tool exported module too", async () => {
  const tools = toolsFrom(
    ["# Build.", "export def build(target) {", '  return "${target}"', "}", "", "# Deploy.", "export def deploy() {", '  return "ok"', "}", ""].join("\n"),
  );
  assert.deepEqual(tools.map((t) => t.name).sort(), ["build", "deploy"]);
  const doc = buildOpenApi(tools, SERVER_INFO);
  const result = await new Validator().validate(doc);
  assert.equal(result.valid, true, `validation failed: ${JSON.stringify(result.errors)}`);
});

test("the Run schema documents result_json (nullable object) and a typed def's request body is the typed schema", () => {
  const tools = toolsFrom(
    [
      "type Point = { x: number }",
      "# Plots.",
      "# p: the point",
      "export def plot(p: Point): Point {",
      '  return "${p}"',
      "}",
    ].join("\n"),
  );
  const doc = buildOpenApi(tools, SERVER_INFO) as any;
  // result_json is documented on the shared Run schema as a nullable object.
  assert.deepEqual(doc.components.schemas.Run.properties.result_json.type, ["object", "null"]);
  // The typed request body is the typed inputSchema (expanded, no $ref).
  const schema = doc.paths["/plot"].post.requestBody.content["application/json"].schema;
  assert.deepEqual(schema.properties.p, {
    type: "object",
    properties: { x: { type: "number" } },
    required: ["x"],
    additionalProperties: false,
    description: "the point",
  });
});
