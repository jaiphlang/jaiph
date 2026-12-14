import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { parsejaiph } from "../../parser";
import { buildTypeWorld } from "../../type-world";
import { deriveTools, type McpToolSpec } from "../shared/mcp-tools";
import type { DefCallResult } from "../shared/workflow-call";
import { createHttpServer, listen } from "./server";
import { ServeHandler } from "./handler";

// `GET /defs` carries each def's `input_schema` / `output_schema` — the same
// objects `tools/list` advertises — even when the OpenAPI document is hidden.

const FILE = "/ws/defs.jh";

function toolsFrom(source: string): McpToolSpec[] {
  const ast = parsejaiph(source, FILE);
  const world = buildTypeWorld(new Map([[FILE, { ast, imports: new Map<string, string>() }]]));
  return deriveTools(ast, FILE, world).tools;
}

const MIXED = [
  "type Reading = { value: number }",
  "type Summary = { count: number }",
  "# Ingests readings.",
  "# note: free text",
  "# readings: the samples",
  'export def ingest(note, readings: [Reading]?, label: string = "x"): Summary {',
  '  return "${note}"',
  "}",
  "",
  "# Echoes text.",
  "export def plain(a, b) {",
  '  return "${a}${b}"',
  "}",
  "",
].join("\n");

async function startServer(tools: McpToolSpec[]): Promise<{ server: Server; port: number }> {
  const portBox = { port: 0 };
  const handler = new ServeHandler({
    version: "0.0.0-test",
    serverTitle: "jaiph — defs.jh",
    getTools: () => tools,
    callTool: async (): Promise<DefCallResult> => ({ text: "ok", isError: false, exitStatus: 0, runDir: "" }),
    maxConcurrent: 4,
    now: () => "2026-12-14T00:00:00.000Z",
    newRunId: () => "run-0",
    getBoundPort: () => portBox.port,
    exposeDocs: false,
  });
  const server = createHttpServer(handler, () => {});
  portBox.port = await listen(server, "127.0.0.1", 0);
  return { server, port: portBox.port };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((r) => {
    server.close(() => r());
    server.closeAllConnections();
  });
}

type DefEntry = { name: string; params: string[]; input_schema: unknown; output_schema?: unknown };
type ListedTool = { name: string; inputSchema: unknown; outputSchema?: unknown };

test("GET /defs with docs hidden returns the same input/output schemas as tools/list", async () => {
  const { server, port } = await startServer(toolsFrom(MIXED));
  try {
    const openapi = await fetch(`http://127.0.0.1:${port}/openapi.json`);
    assert.equal(openapi.status, 404, "docs are hidden");

    const res = await fetch(`http://127.0.0.1:${port}/defs`);
    assert.equal(res.status, 200);
    const defs = ((await res.json()) as { defs: DefEntry[] }).defs;

    const mcp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const listed = ((await mcp.json()) as { result: { tools: ListedTool[] } }).result.tools;

    const ingest = defs.find((d) => d.name === "ingest")!;
    const ingestTool = listed.find((t) => t.name === "ingest")!;
    assert.deepEqual(ingest.params, ["note", "readings", "label"], "params stays a list of names");
    assert.deepEqual(ingest.input_schema, ingestTool.inputSchema);
    assert.deepEqual(ingest.output_schema, ingestTool.outputSchema);
    assert.ok(ingest.output_schema, "a typed record return carries output_schema");

    // Pin the shapes the client relies on: untyped text, optional array, default.
    const props = (ingest.input_schema as { properties: Record<string, any>; required: string[] }).properties;
    assert.deepEqual(props.note, { type: "string", description: "free text" });
    assert.equal(props.readings.type, "array");
    assert.equal(props.readings.description, "the samples");
    assert.equal(props.label.default, "x");
    assert.deepEqual((ingest.input_schema as { required: string[] }).required, ["note"]);

    const plain = defs.find((d) => d.name === "plain")!;
    const plainTool = listed.find((t) => t.name === "plain")!;
    assert.deepEqual(plain.input_schema, plainTool.inputSchema);
    assert.equal("output_schema" in plain, false, "no output_schema key without a typed record return");
  } finally {
    await closeServer(server);
  }
});

test("GET /defs: an untyped def's input_schema lists every parameter as a required string", async () => {
  const { server, port } = await startServer(toolsFrom(MIXED));
  try {
    const defs = ((await (await fetch(`http://127.0.0.1:${port}/defs`)).json()) as { defs: DefEntry[] }).defs;
    const plain = defs.find((d) => d.name === "plain")!;
    assert.deepEqual(plain.input_schema, {
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string" } },
      required: ["a", "b"],
      additionalProperties: false,
    });
  } finally {
    await closeServer(server);
  }
});
