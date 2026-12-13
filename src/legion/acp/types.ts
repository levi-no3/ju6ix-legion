/**
 * Agent Client Protocol vocabulary.
 *
 * Legion implements the JSON-RPC subset an automation client needs: session
 * creation/loading, prompts, cancellation, and the standard update stream.
 * Shapes follow the public Agent Client Protocol schema.
 *
 * @module legion/acp/types
 */

export const ACP_PROTOCOL_VERSION = 1;

export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

/** One prompt content block. */
export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "audio"; data: string; mimeType: string }
  | {
      type: "resource_link";
      uri: string;
      name: string;
      mimeType?: string;
      title?: string;
      description?: string;
      size?: number;
    }
  | {
      type: "resource";
      resource: { uri: string; mimeType?: string; text?: string; blob?: string };
    };

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "other";

export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type AcpToolCallContent =
  | { type: "content"; content: AcpContentBlock }
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export interface AcpToolCallLocation {
  path: string;
  line?: number;
}

export interface AcpPlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

/** The standard update stream carried by `session/update`. */
export type AcpSessionUpdate =
  | { sessionUpdate: "user_message_chunk"; content: AcpContentBlock }
  | { sessionUpdate: "agent_message_chunk"; messageId?: string; content: AcpContentBlock }
  | { sessionUpdate: "agent_thought_chunk"; messageId?: string; content: AcpContentBlock }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind?: AcpToolKind;
      status?: AcpToolStatus;
      content?: AcpToolCallContent[];
      locations?: AcpToolCallLocation[];
      rawInput?: unknown;
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      title?: string;
      status?: AcpToolStatus;
      content?: AcpToolCallContent[];
      locations?: AcpToolCallLocation[];
      rawInput?: unknown;
      rawOutput?: unknown;
    }
  | { sessionUpdate: "plan"; entries: AcpPlanEntry[] }
  | { sessionUpdate: "usage_update"; used: number; size: number };

/** One prompt execution. */
export interface AcpPromptInput {
  sessionId: string;
  prompt: readonly AcpContentBlock[];
  signal: AbortSignal;
  /** Publish one session update to the client. */
  emit(update: AcpSessionUpdate): void;
}

export interface AcpPromptResult {
  stopReason?: AcpStopReason;
}

export interface AcpNewSessionInput {
  sessionId: string;
  cwd?: string;
  mcpServers: readonly unknown[];
}

export interface AcpSessionLoadInput {
  cwd?: string;
  mcpServers: readonly unknown[];
}

/**
 * The application half of the bridge. A handler owns real agent sessions; the
 * bridge owns protocol framing and lifecycle.
 */
export interface AcpSessionHandler {
  newSession(input: AcpNewSessionInput): Promise<void> | void;
  loadSession?(sessionId: string, input: AcpSessionLoadInput): Promise<void> | void;
  resumeSession?(sessionId: string, input: AcpSessionLoadInput): Promise<void> | void;
  prompt(input: AcpPromptInput): Promise<AcpPromptResult> | AcpPromptResult;
  closeSession?(sessionId: string): Promise<void> | void;
  authenticate?(methodId: string): Promise<void> | void;
}

/** Wire result of `initialize`. */
export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo: { name: string; version: string };
  agentCapabilities: {
    mcpCapabilities: { http: boolean; sse: boolean };
    promptCapabilities: { image: boolean; audio: boolean; embeddedContext: boolean };
    sessionCapabilities: { resume: Record<string, never> };
  };
  authMethods: readonly unknown[];
}

export type AcpErrorCode =
  | "ACP_INVALID_REQUEST"
  | "ACP_INVALID_PARAMS"
  | "ACP_METHOD_NOT_FOUND"
  | "ACP_MALFORMED_MESSAGE"
  | "ACP_MESSAGE_TOO_LARGE"
  | "ACP_SESSION_NOT_FOUND"
  | "ACP_SESSION_BUSY"
  | "ACP_PROMPT_FAILED"
  | "ACP_NOT_SUPPORTED";

export interface AcpBridgeOptions {
  handler: AcpSessionHandler;
  /** Write one outbound protocol message. */
  emit?: (message: unknown) => void;
  serverName?: string;
  serverVersion?: string;
  createSessionId?: () => string;
  maxMessageBytes?: number;
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
}
