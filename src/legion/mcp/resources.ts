import type { McpClient } from "./client.js";
import { mcpResourceText } from "./client.js";
import type { McpRegistration } from "./tools.js";
import type { LegionTool, ToolRegistry } from "../tools/registry.js";

function nameFor(server: string, suffix: string): string {
  return `mcp__${server.replace(/[^A-Za-z0-9_.-]/g, "_")}__${suffix}`;
}

export function registerMcpResourceTools(
  registry: ToolRegistry,
  client: McpClient,
  serverName: string,
): McpRegistration {
  const listName = nameFor(serverName, "list_resources");
  const readName = nameFor(serverName, "read_resource");
  const tools: LegionTool[] = [
    {
      name: listName,
      description: `List resources exposed by MCP server "${serverName}".`,
      parameters: { type: "object", properties: {}, additionalProperties: false },
      requiresApproval: false,
      preview: () => `${serverName}:list_resources`,
      async execute() {
        const resources = await client.listResources();
        return {
          content: JSON.stringify(resources, null, 2),
          summary: `${resources.length} resources`,
        };
      },
    },
    {
      name: readName,
      description: `Read a resource from MCP server "${serverName}" by URI.`,
      parameters: {
        type: "object",
        properties: { uri: { type: "string", description: "MCP resource URI." } },
        required: ["uri"],
        additionalProperties: false,
      },
      requiresApproval: false,
      preview: (input) =>
        `${serverName}:read_resource ${(input as { uri?: unknown })?.uri ?? ""}`.slice(0, 300),
      async execute(input, ctx) {
        const uri = (input as { uri?: unknown })?.uri;
        if (typeof uri !== "string" || !uri) throw new Error("Resource URI is required.");
        const result = await client.readResource(uri, ctx.signal);
        const text = mcpResourceText(result);
        return { content: text || JSON.stringify(result) };
      },
    },
  ];
  const disposeRegistry = registry.register(tools);
  return {
    server: serverName,
    tools: tools.map((tool) => tool.name),
    dispose: disposeRegistry,
  };
}
