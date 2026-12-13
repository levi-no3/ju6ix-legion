export type LlmProviderId = string;
export type LlmModelId = string;
export type LlmMessageId = string;
export type LlmToolCallId = string;

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ReasoningBlock {
  type: "reasoning";
  text: string;
}

export interface ToolCallBlock {
  type: "tool-call";
  id: LlmToolCallId;
  name: string;
  arguments: string;
}

export type ContentBlock = TextBlock | ReasoningBlock | ToolCallBlock;

export type MessageRole = "user" | "assistant" | "system" | "developer" | "tool";

export interface ModelMessageSource {
  kind: "model";
  provider: string;
  model: string;
  replayState?: unknown;
}

export interface ToolMessageSource {
  kind: "tool";
  callId: string;
}

export interface MessageSourceMap {
  "model": ModelMessageSource;
  "tool": ToolMessageSource;
}

export type MessageSource = MessageSourceMap[keyof MessageSourceMap];

export interface LlmMessage {
  id: LlmMessageId;
  role: MessageRole;
  content: ContentBlock[];
  source?: MessageSource;
  toolCallId?: string;
  name?: string;
  isError?: boolean;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export interface LlmFailure {
  message: string;
  code: string;
  status?: number;
  providerRetryAfterMs?: number;
  requestId?: string;
  offloadImages?: number;
}

export type FinishReason =
  | "stop"
  | "tool-calls"
  | "max-tokens"
  | "aborted"
  | "error"
  | (string & {});

export interface LlmProviderInfo {
  id: string;
  name: string;
}

export type ModelModality = "text" | "image";

export interface LlmModelInfo {
  id: string;
  provider: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities?: readonly ModelModality[];
}

export interface LlmResolvedModelInfo extends LlmModelInfo {
  contextWindow: number;
  maxOutputTokens: number;
}

export interface LlmModelContext {
  provider: string;
  model: string;
  contextWindow: number;
  maxOutputTokens: number;
}

export interface LlmConfigurableProvider {
  provider: string;
  displayName: string;
  settingsNs: string;
}

export interface LlmDiscoveredModel {
  id: string;
  provider: string;
  name?: string;
}

export interface LlmImageRequestPrice {
  visualTokens: number;
  text: string;
}

export interface LlmImageRequestPricing {
  priceImages(images: readonly unknown[]): readonly LlmImageRequestPrice[];
}

export interface GenerateOptions {
  provider: string;
  model: string;
  system?: string;
  messages: LlmMessage[];
  tools?: ToolSchema[];
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  signal?: AbortSignal;
}

export type LlmCallConfig = GenerateOptions;

export type StreamChunk =
  | { type: "text-delta"; text: string }
  | { type: "reasoning-delta"; text: string }
  | { type: "tool-call"; id: string; name: string; arguments: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "finish"; reason: FinishReason }
  | { type: "error"; failure: LlmFailure };
