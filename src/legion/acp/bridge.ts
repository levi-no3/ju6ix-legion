/**
 * ACP JSON-RPC bridge.
 *
 * `dispatch` accepts one decoded wire message and returns the response message
 * (or `undefined` for notifications). The bridge is transport-agnostic: stdio
 * wiring lives in {@link AcpService}.
 *
 * @module legion/acp/bridge
 */

import { randomUuid } from "../kernel/crypto.js";
import { AcpError, acpErrorBody } from "./errors.js";
import {
  ACP_PROTOCOL_VERSION,
  type AcpBridgeOptions,
  type AcpContentBlock,
  type AcpInitializeResult,
  type AcpSessionHandler,
  type AcpSessionUpdate,
  type AcpStopReason,
} from "./types.js";

interface SessionRecord {
  id: string;
  cwd?: string;
  mcpServers: readonly unknown[];
  controller: AbortController | undefined;
  busy: boolean;
}

type JsonRpcId = string | number;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new AcpError("ACP_INVALID_PARAMS", `"${key}" must be a non-empty string.`);
  }
  return value;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = optionalString(record, key);
  if (value === undefined) {
    throw new AcpError("ACP_INVALID_PARAMS", `"${key}" is required.`);
  }
  return value;
}

function optionalArray(record: Record<string, unknown>, key: string): unknown[] | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new AcpError("ACP_INVALID_PARAMS", `"${key}" must be an array.`);
  }
  return value;
}

function contentBlock(value: unknown, index: number): AcpContentBlock {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new AcpError("ACP_INVALID_PARAMS", `"prompt[${index}]" is not a content block.`);
  }
  switch (value.type) {
    case "text":
      if (typeof value.text !== "string") {
        throw new AcpError("ACP_INVALID_PARAMS", `"prompt[${index}].text" must be a string.`);
      }
      return { type: "text", text: value.text };
    case "image":
    case "audio":
      if (typeof value.data !== "string" || typeof value.mimeType !== "string") {
        throw new AcpError(
          "ACP_INVALID_PARAMS",
          `"prompt[${index}]" needs string data and mimeType fields.`,
        );
      }
      return { type: value.type, data: value.data, mimeType: value.mimeType };
    case "resource_link": {
      if (typeof value.uri !== "string" || typeof value.name !== "string") {
        throw new AcpError(
          "ACP_INVALID_PARAMS",
          `"prompt[${index}]" needs string uri and name fields.`,
        );
      }
      const block: AcpContentBlock = { type: "resource_link", uri: value.uri, name: value.name };
      if (typeof value.mimeType === "string") block.mimeType = value.mimeType;
      if (typeof value.title === "string") block.title = value.title;
      if (typeof value.description === "string") block.description = value.description;
      if (typeof value.size === "number") block.size = value.size;
      return block;
    }
    case "resource": {
      const resource = value.resource;
      if (!isRecord(resource) || typeof resource.uri !== "string") {
        throw new AcpError(
          "ACP_INVALID_PARAMS",
          `"prompt[${index}].resource" needs a string uri.`,
        );
      }
      const normalized: { uri: string; mimeType?: string; text?: string; blob?: string } = {
        uri: resource.uri,
      };
      if (typeof resource.mimeType === "string") normalized.mimeType = resource.mimeType;
      if (typeof resource.text === "string") normalized.text = resource.text;
      if (typeof resource.blob === "string") normalized.blob = resource.blob;
      return { type: "resource", resource: normalized };
    }
    default:
      throw new AcpError(
        "ACP_INVALID_PARAMS",
        `"prompt[${index}]" has unsupported block type "${value.type}".`,
      );
  }
}

/**
 * Protocol state machine for one client connection.
 */
export class AcpBridge {
  private readonly handler: AcpSessionHandler;
  private readonly emitMessage: (message: unknown) => void;
  private readonly serverName: string;
  private readonly serverVersion: string;
  private readonly createSessionId: () => string;
  private readonly promptCapabilities: {
    image: boolean;
    audio: boolean;
    embeddedContext: boolean;
  };
  private readonly sessions = new Map<string, SessionRecord>();
  private closed = false;

  constructor(options: AcpBridgeOptions) {
    this.handler = options.handler;
    this.emitMessage = options.emit ?? (() => undefined);
    this.serverName = options.serverName ?? "ju6ix-legion";
    this.serverVersion = options.serverVersion ?? "1.0.0";
    this.createSessionId = options.createSessionId ?? randomUuid;
    this.promptCapabilities = {
      image: options.promptCapabilities?.image ?? false,
      audio: options.promptCapabilities?.audio ?? false,
      embeddedContext: options.promptCapabilities?.embeddedContext ?? false,
    };
  }

  /** Session ids known to this connection. */
  sessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  /** True once {@link close} ran. */
  get disposed(): boolean {
    return this.closed;
  }

  /**
   * Handle one decoded message. Returns the JSON-RPC response for requests and
   * `undefined` for notifications.
   */
  async dispatch(message: unknown): Promise<unknown | undefined> {
    if (this.closed) {
      throw new AcpError("ACP_INVALID_REQUEST", "The ACP bridge is closed.");
    }
    if (!isRecord(message)) {
      return this.errorResponse(null, new AcpError("ACP_INVALID_REQUEST", "ACP message must be an object."));
    }
    const id = message.id;
    const hasId = id !== undefined && id !== null;
    if (hasId && typeof id !== "string" && typeof id !== "number") {
      return this.errorResponse(null, new AcpError("ACP_INVALID_REQUEST", "JSON-RPC id must be a string or number."));
    }
    if (typeof message.method !== "string" || message.method.trim() === "") {
      if (!hasId) return undefined;
      return this.errorResponse(
        id as JsonRpcId,
        new AcpError("ACP_INVALID_REQUEST", "JSON-RPC message has no method."),
      );
    }
    try {
      const result = await this.dispatchMethod(message.method, message.params);
      if (!hasId) return undefined;
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (!hasId) return undefined;
      return this.errorResponse(id as JsonRpcId, error);
    }
  }

  /** Abort every in-flight prompt and release handler sessions. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const records = [...this.sessions.values()];
    this.sessions.clear();
    for (const record of records) {
      record.controller?.abort();
      try {
        await this.handler.closeSession?.(record.id);
      } catch {
        // Shutdown is best-effort.
      }
    }
  }

  private async dispatchMethod(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize();
      case "authenticate":
        return this.authenticate(params);
      case "session/new":
        return this.newSession(params);
      case "session/load":
        return this.loadSession(params);
      case "session/resume":
        return this.resumeSession(params);
      case "session/prompt":
        return this.prompt(params);
      case "session/cancel":
        this.cancel(params);
        return null;
      default:
        throw new AcpError("ACP_METHOD_NOT_FOUND", `Unknown ACP method "${method}".`);
    }
  }

  private initialize(): AcpInitializeResult {
    return {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentInfo: { name: this.serverName, version: this.serverVersion },
      agentCapabilities: {
        mcpCapabilities: { http: true, sse: false },
        promptCapabilities: { ...this.promptCapabilities },
        sessionCapabilities: { resume: {} },
      },
      authMethods: [],
    };
  }

  private async authenticate(params: unknown): Promise<null> {
    const record = this.paramsObject(params);
    const methodId = requiredString(record, "methodId");
    await this.handler.authenticate?.(methodId);
    return null;
  }

  private async newSession(params: unknown): Promise<{ sessionId: string }> {
    const record = this.paramsObject(params);
    const cwd = optionalString(record, "cwd");
    const mcpServers = optionalArray(record, "mcpServers") ?? [];
    const sessionId = this.createSessionId();
    if (!sessionId || this.sessions.has(sessionId)) {
      throw new AcpError("ACP_INVALID_REQUEST", "The configured session id generator produced a duplicate id.");
    }
    await this.handler.newSession({
      sessionId,
      ...(cwd === undefined ? {} : { cwd }),
      mcpServers,
    });
    this.sessions.set(sessionId, {
      id: sessionId,
      ...(cwd === undefined ? {} : { cwd }),
      mcpServers,
      controller: undefined,
      busy: false,
    });
    return { sessionId };
  }

  private async loadSession(params: unknown): Promise<Record<string, never>> {
    if (this.handler.loadSession === undefined) {
      throw new AcpError("ACP_NOT_SUPPORTED", "This ACP handler cannot load sessions.");
    }
    const record = this.paramsObject(params);
    const sessionId = requiredString(record, "sessionId");
    const cwd = optionalString(record, "cwd");
    const mcpServers = optionalArray(record, "mcpServers") ?? [];
    await this.handler.loadSession(sessionId, {
      ...(cwd === undefined ? {} : { cwd }),
      mcpServers,
    });
    this.sessions.set(sessionId, {
      id: sessionId,
      ...(cwd === undefined ? {} : { cwd }),
      mcpServers,
      controller: undefined,
      busy: false,
    });
    return {};
  }

  private async resumeSession(params: unknown): Promise<Record<string, never>> {
    if (this.handler.resumeSession === undefined) {
      throw new AcpError("ACP_NOT_SUPPORTED", "This ACP handler cannot resume sessions.");
    }
    const record = this.paramsObject(params);
    const sessionId = requiredString(record, "sessionId");
    const cwd = optionalString(record, "cwd");
    const existing = this.sessions.get(sessionId);
    if (existing?.cwd !== undefined && cwd !== undefined && existing.cwd !== cwd) {
      throw new AcpError(
        "ACP_INVALID_PARAMS",
        `Session "${sessionId}" was created in "${existing.cwd}", not "${cwd}".`,
      );
    }
    const mcpServers = optionalArray(record, "mcpServers") ?? [];
    await this.handler.resumeSession(sessionId, {
      ...(cwd === undefined ? {} : { cwd }),
      mcpServers,
    });
    this.sessions.set(sessionId, {
      id: sessionId,
      ...(existing?.cwd === undefined && cwd === undefined ? {} : { cwd: existing?.cwd ?? cwd }),
      mcpServers,
      controller: undefined,
      busy: false,
    });
    return {};
  }

  private async prompt(params: unknown): Promise<{ stopReason: AcpStopReason }> {
    const record = this.paramsObject(params);
    const sessionId = requiredString(record, "sessionId");
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new AcpError("ACP_SESSION_NOT_FOUND", `Session "${sessionId}" is not open.`);
    }
    if (session.busy) {
      throw new AcpError("ACP_SESSION_BUSY", `Session "${sessionId}" already has an active prompt.`);
    }
    const rawPrompt = record.prompt;
    if (!Array.isArray(rawPrompt) || rawPrompt.length === 0) {
      throw new AcpError("ACP_INVALID_PARAMS", '"prompt" must be a non-empty array of content blocks.');
    }
    const prompt = rawPrompt.map((value, index) => contentBlock(value, index));
    const controller = new AbortController();
    session.controller = controller;
    session.busy = true;
    const emit = (update: AcpSessionUpdate): void => {
      this.emitMessage({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update },
      });
    };
    try {
      const result = await this.handler.prompt({
        sessionId,
        prompt,
        signal: controller.signal,
        emit,
      });
      const stopReason: AcpStopReason = controller.signal.aborted
        ? "cancelled"
        : result?.stopReason ?? "end_turn";
      return { stopReason };
    } catch (error) {
      if (controller.signal.aborted) return { stopReason: "cancelled" };
      if (error instanceof AcpError) throw error;
      throw new AcpError(
        "ACP_PROMPT_FAILED",
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    } finally {
      session.busy = false;
      session.controller = undefined;
    }
  }

  private cancel(params: unknown): void {
    const record = this.paramsObject(params);
    const sessionId = requiredString(record, "sessionId");
    this.sessions.get(sessionId)?.controller?.abort();
  }

  private paramsObject(params: unknown): Record<string, unknown> {
    if (params === undefined || params === null) return {};
    if (!isRecord(params)) {
      throw new AcpError("ACP_INVALID_PARAMS", "ACP params must be an object.");
    }
    return params;
  }

  private errorResponse(id: JsonRpcId | null, error: unknown): Record<string, unknown> {
    return { jsonrpc: "2.0", id, error: acpErrorBody(error) };
  }
}
