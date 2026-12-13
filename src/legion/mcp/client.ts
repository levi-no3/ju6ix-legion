import type {
  JsonRpcError,
  JsonRpcMessage,
  JsonRpcResponse,
  McpTextContent,
  McpToolCallResult,
  McpToolDefinition,
  McpTransport,
} from "./types.js";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup?: () => void;
}

export class McpClient {
  private readonly pending = new Map<string | number, PendingRequest>();
  private nextId = 0;
  private closed = false;
  private readonly unsubscribeMessage: () => void;
  private readonly unsubscribeClose: () => void;

  constructor(
    private readonly transport: McpTransport,
    private readonly clientInfo = { name: "ju6ix-legion", version: "1.0.0" },
  ) {
    this.unsubscribeMessage = transport.onMessage((message) => this.handleMessage(message));
    this.unsubscribeClose = transport.onClose((error) => this.close(error ?? new Error("MCP transport closed.")));
  }

  async initialize(): Promise<unknown> {
    const result = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: this.clientInfo,
    });
    this.notify("notifications/initialized");
    return result;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const result = await this.request("tools/list", {});
    const tools = (result as { tools?: unknown } | undefined)?.tools;
    if (!Array.isArray(tools)) return [];
    return tools.filter(
      (tool): tool is McpToolDefinition =>
        Boolean(tool) &&
        typeof tool === "object" &&
        typeof (tool as { name?: unknown }).name === "string",
    );
  }

  async listResources(): Promise<import("./types.js").McpResourceDefinition[]> {
    const result = await this.request("resources/list", {});
    const resources = (result as { resources?: unknown } | undefined)?.resources;
    return Array.isArray(resources)
      ? resources.filter(
          (resource): resource is import("./types.js").McpResourceDefinition =>
            Boolean(resource) &&
            typeof resource === "object" &&
            typeof (resource as { uri?: unknown }).uri === "string",
        )
      : [];
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<import("./types.js").McpResourceContents> {
    const result = await this.request("resources/read", { uri }, signal);
    return result && typeof result === "object"
      ? (result as import("./types.js").McpResourceContents)
      : {};
  }

  async callTool(name: string, arguments_: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolCallResult> {
    const result = await this.request("tools/call", { name, arguments: arguments_ }, signal);
    return result && typeof result === "object" ? (result as McpToolCallResult) : {};
  }

  request(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("MCP client is closed."));
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = { resolve, reject };
      if (signal) {
        if (signal.aborted) {
          reject(new Error("MCP request aborted."));
          return;
        }
        const onAbort = (): void => {
          this.pending.delete(id);
          reject(new Error("MCP request aborted."));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, pending);
      try {
        this.transport.send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
      } catch (error) {
        this.pending.delete(id);
        pending.cleanup?.();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.transport.send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  close(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeMessage();
    this.unsubscribeClose();
    const reason = error ?? new Error("MCP client closed.");
    for (const pending of this.pending.values()) {
      pending.cleanup?.();
      pending.reject(reason);
    }
    this.pending.clear();
    this.transport.close();
  }

  private handleMessage(message: JsonRpcMessage): void {
    if (!("id" in message) || ("method" in message)) return;
    const response = message as JsonRpcResponse;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    pending.cleanup?.();
    if (response.error) {
      pending.reject(new Error(formatRpcError(response.error)));
    } else {
      pending.resolve(response.result);
    }
  }
}

function formatRpcError(error: JsonRpcError): string {
  return `${error.message} (${error.code})`;
}

export function mcpText(result: McpToolCallResult): string {
  if (!result.content || result.content.length === 0) return "";
  return result.content
    .map((item) => (item.type === "text" ? (item as McpTextContent).text : JSON.stringify(item)))
    .join("\n");
}

export function mcpResourceText(
  result: import("./types.js").McpResourceContents,
): string {
  return (result.contents ?? [])
    .map((entry) => entry.text ?? (entry.blob ? `[base64 ${entry.mimeType ?? "application/octet-stream"}]` : ""))
    .filter(Boolean)
    .join("\n");
}
