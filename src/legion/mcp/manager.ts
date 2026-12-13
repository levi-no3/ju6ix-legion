import { McpClient } from "./client.js";
import { StdioMcpTransport } from "./stdio-transport.js";
import { registerMcpResourceTools } from "./resources.js";
import { registerMcpTools, type McpRegistration } from "./tools.js";
import type { McpTransport } from "./types.js";
import type { ToolRegistry } from "../tools/registry.js";

export interface McpServerConfig {
  name: string;
  command: string;
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  resources?: boolean;
}

export interface McpManagerOptions {
  registry: ToolRegistry;
  transportFactory?: (config: McpServerConfig) => McpTransport;
}

interface ManagedServer {
  registration: McpRegistration;
  resources?: McpRegistration;
  client: McpClient;
}

export class McpManager {
  private readonly servers = new Map<string, ManagedServer>();

  constructor(private readonly options: McpManagerOptions) {}

  async connect(config: McpServerConfig): Promise<McpRegistration> {
    if (this.servers.has(config.name)) {
      throw new Error(`MCP server "${config.name}" is already connected.`);
    }
    const transport =
      this.options.transportFactory?.(config) ??
      new StdioMcpTransport(config.command, config.args ?? [], {
        cwd: config.cwd,
        env: config.env,
      });
    const client = new McpClient(transport);
    try {
      const registration = await registerMcpTools(this.options.registry, client, config.name);
      const resources =
        config.resources === false
          ? undefined
          : registerMcpResourceTools(this.options.registry, client, config.name);
      this.servers.set(config.name, { registration, resources, client });
      return {
        server: config.name,
        tools: [
          ...registration.tools,
          ...(resources?.tools ?? []),
        ],
        dispose: () => {
          if (this.servers.get(config.name)?.client === client) {
            this.servers.delete(config.name);
          }
          resources?.dispose();
          registration.dispose();
          client.close();
        },
      };
    } catch (error) {
      client.close();
      throw error;
    }
  }

  async disconnect(name: string): Promise<void> {
    const server = this.servers.get(name);
    if (!server) return;
    this.servers.delete(name);
    server.resources?.dispose();
    server.registration.dispose();
    server.client.close();
  }

  list(): string[] {
    return [...this.servers.keys()];
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.servers.keys()].map((name) => this.disconnect(name)));
  }
}
