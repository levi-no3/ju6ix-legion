import type { McpClient } from "./client.js";
import { mcpText } from "./client.js";
import type { ToolRegistry, LegionTool } from "../tools/registry.js";

function sanitizeToolName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, "_");
}

export interface McpRegistration {
  server: string;
  tools: string[];
  dispose(): void;
}

export async function registerMcpTools(
  registry: ToolRegistry,
  client: McpClient,
  serverName: string,
): Promise<McpRegistration> {
  await client.initialize();
  const definitions = await client.listTools();
  const tools: LegionTool[] = definitions.map((definition) => {
    const name = sanitizeToolName(`mcp__${serverName}__${definition.name}`);
    const parameters =
      definition.inputSchema && typeof definition.inputSchema === "object"
        ? definition.inputSchema
        : { type: "object", properties: {} };
    return {
      name,
      description:
        definition.description ??
        `MCP tool "${definition.name}" from server "${serverName}".`,
      parameters,
      requiresApproval: true,
      preview: (input) => `${serverName}:${definition.name} ${JSON.stringify(input)}`.slice(0, 300),
      async execute(input, ctx) {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error(`MCP tool "${definition.name}" expects an object argument.`);
        }
        const result = await client.callTool(
          definition.name,
          input as Record<string, unknown>,
          ctx.signal,
        );
        const text = mcpText(result);
        return {
          content: text || JSON.stringify(result),
          ...(result.isError === undefined ? {} : { isError: result.isError }),
        };
      },
    };
  });
  const disposeRegistry = registry.register(tools);
  let disposed = false;
  return {
    server: serverName,
    tools: tools.map((tool) => tool.name),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      disposeRegistry();
      client.close();
    },
  };
}
