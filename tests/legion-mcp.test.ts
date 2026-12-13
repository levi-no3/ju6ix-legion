import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "../src/legion/kernel/index.js";
import {
  McpClient,
  McpManager,
  mcpText,
  registerMcpTools,
  type JsonRpcMessage,
  type McpTransport,
} from "../src/legion/mcp/index.js";
import { ToolRegistry } from "../src/legion/tools/index.js";
import { SessionStore } from "../src/legion/session/index.js";

class FakeTransport implements McpTransport {
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>();
  private readonly closeListeners = new Set<(error?: Error) => void>();
  readonly sent: JsonRpcMessage[] = [];
  closed = false;

  send(message: JsonRpcMessage): void {
    this.sent.push(message);
    if (!("id" in message) || "method" in message === false) return;
    const request = message as { id: number; method: string; params?: { name?: string; arguments?: { text?: string } } };
    let result: unknown = {};
    if (request.method === "tools/list") {
      result = {
        tools: [
          {
            name: "echo",
            description: "Echo input",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
          },
        ],
      };
    } else if (request.method === "tools/call") {
      result = {
        content: [{ type: "text", text: `mcp:${request.params?.arguments?.text ?? ""}` }],
      };
    } else if (request.method === "resources/list") {
      result = { resources: [{ uri: "mem://note", name: "note" }] };
    } else if (request.method === "resources/read") {
      result = { contents: [{ uri: "mem://note", text: "resource text" }] };
    }
    queueMicrotask(() => {
      for (const listener of this.messageListeners) {
        listener({ jsonrpc: "2.0", id: request.id, result });
      }
    });
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onClose(listener: (error?: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closeListeners) listener();
  }
}

test("MCP client initializes, lists, calls tools, and registers them", async () => {
  const transport = new FakeTransport();
  const client = new McpClient(transport);
  await client.initialize();
  const definitions = await client.listTools();
  assert.equal(definitions[0]?.name, "echo");
  const result = await client.callTool("echo", { text: "hello" });
  assert.equal(mcpText(result), "mcp:hello");
  assert.ok(transport.sent.some((message) => "method" in message && message.method === "notifications/initialized"));

  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  const registration = await registerMcpTools(registry, new McpClient(transport), "demo");
  assert.deepEqual(registration.tools, ["mcp__demo__echo"]);
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: process.cwd() });
  const executed = await registry.execute(
    "mcp__demo__echo",
    { text: "world" },
    { session, cwd: process.cwd(), signal: new AbortController().signal },
  );
  assert.equal(executed.content, "mcp:world");
  assert.equal(registry.get("mcp__demo__echo")?.requiresApproval, true);
  registration.dispose();
  assert.equal(registry.list().length, 0);
  await fiber.dispose();
  await ctx.dispose();
  client.close();
});

test("MCP manager registers resource tools and disconnects cleanly", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  const manager = new McpManager({ registry, transportFactory: () => new FakeTransport() });
  const registration = await manager.connect({ name: "demo", command: "unused" });
  assert.ok(registration.tools.includes("mcp__demo__list_resources"));
  assert.ok(registration.tools.includes("mcp__demo__read_resource"));
  assert.equal(registry.get("mcp__demo__list_resources")?.requiresApproval, false);
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: process.cwd() });
  const ctx2 = { session, cwd: process.cwd(), signal: new AbortController().signal };
  const listed = await registry.execute("mcp__demo__list_resources", {}, ctx2);
  assert.match(listed.content, /mem:\/\/note/);
  const read = await registry.execute("mcp__demo__read_resource", { uri: "mem://note" }, ctx2);
  assert.equal(read.content, "resource text");
  await manager.disconnect("demo");
  assert.equal(manager.list().length, 0);
  await fiber.dispose();
  await ctx.dispose();
});
