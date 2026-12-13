import type {
  ChatRequest,
  Message as LegacyMessage,
  Provider,
  ToolSchema as LegacyToolSchema,
} from "../../types.js";
import { LlmAdapter } from "./runtime.js";
import { messageText } from "./messages.js";
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  StreamChunk,
  ToolCallBlock,
} from "./types.js";

function textFromBlocks(blocks: GenerateOptions["messages"][number]["content"]): string {
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function toolCallsFromBlocks(blocks: GenerateOptions["messages"][number]["content"]): ToolCallBlock[] {
  return blocks.filter((block): block is ToolCallBlock => block.type === "tool-call");
}

function toLegacyMessages(options: GenerateOptions): { system: string; messages: LegacyMessage[] } {
  const system: string[] = options.system ? [options.system] : [];
  const messages: LegacyMessage[] = [];
  for (const message of options.messages) {
    if (message.role === "system" || message.role === "developer") {
      system.push(messageText(message));
      continue;
    }
    if (message.role === "tool") {
      messages.push({
        role: "tool",
        toolCallId: message.toolCallId ?? "",
        name: message.name ?? "tool",
        content: messageText(message),
        isError: message.isError,
      });
      continue;
    }
    if (message.role === "assistant") {
      const toolCalls = toolCallsFromBlocks(message.content).map((call) => ({
        id: call.id,
        name: call.name,
        arguments: call.arguments,
      }));
      messages.push({
        role: "assistant",
        content: textFromBlocks(message.content),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
      continue;
    }
    messages.push({ role: "user", content: textFromBlocks(message.content) });
  }
  return { system: system.join("\n\n"), messages };
}

export interface ProviderAdapterOptions {
  contextWindow?: number;
  maxOutputTokens?: number;
  models?: LlmModelInfo[];
}

export class ProviderAdapter extends LlmAdapter {
  private readonly models: LlmModelInfo[];
  private readonly contextWindow: number;
  private readonly maxOutputTokens: number;

  constructor(
    private readonly provider: Provider,
    private readonly displayName: string = provider.name,
    options: ProviderAdapterOptions = {},
  ) {
    super();
    this.models = options.models ?? [];
    this.contextWindow = options.contextWindow ?? 128_000;
    this.maxOutputTokens = options.maxOutputTokens ?? 8_192;
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.displayName };
  }

  override async listModels(provider: string): Promise<LlmModelInfo[]> {
    return this.models
      .filter((model) => model.provider === provider)
      .map((model) => ({ ...model }));
  }

  override async resolveModelInfo(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<import("./types.js").LlmResolvedModelInfo> {
    const found = (await this.listModels(provider)).find((entry) => entry.id === model);
    void signal;
    return {
      id: model,
      provider,
      contextWindow: found?.contextWindow ?? this.contextWindow,
      maxOutputTokens: found?.maxOutputTokens ?? this.maxOutputTokens,
      inputModalities: found?.inputModalities ?? ["text"],
    };
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const { system, messages } = toLegacyMessages(options);
    const request: ChatRequest = {
      model: options.model,
      system,
      messages,
      tools: (options.tools ?? []) as LegacyToolSchema[],
      temperature: options.temperature ?? 0.2,
      maxTokens: options.maxTokens ?? 4_096,
      contextWindow: 128_000,
      ...(options.reasoningEffort
        ? { effort: options.reasoningEffort as ChatRequest["effort"] }
        : {}),
      signal: options.signal,
    };

    const queue: StreamChunk[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    let failure: unknown;
    let streamedText = false;
    let streamedReasoning = false;
    const push = (chunk: StreamChunk): void => {
      queue.push(chunk);
      wake?.();
      wake = undefined;
    };

    void this.provider
      .stream(request, {
        onText: (text) => {
          streamedText = true;
          push({ type: "text-delta", text });
        },
        onReasoning: (text) => {
          streamedReasoning = true;
          push({ type: "reasoning-delta", text });
        },
      })
      .then((result) => {
        if (!streamedText && result.content) push({ type: "text-delta", text: result.content });
        if (!streamedReasoning && "reasoning" in result && typeof result.reasoning === "string") {
          push({ type: "reasoning-delta", text: result.reasoning });
        }
        for (const call of result.toolCalls) {
          push({
            type: "tool-call",
            id: call.id,
            name: call.name,
            arguments: call.arguments,
          });
        }
        if (result.usage) {
          push({
            type: "usage",
            usage: {
              inputTokens: result.usage.inputTokens ?? 0,
              outputTokens: result.usage.outputTokens ?? 0,
            },
          });
        }
        push({
          type: "finish",
          reason:
            result.finishReason ??
            (result.toolCalls.length > 0 ? "tool-calls" : "stop"),
        });
      })
      .catch((error: unknown) => {
        failure = error;
      })
      .finally(() => {
        done = true;
        wake?.();
        wake = undefined;
      });

    for (;;) {
      while (queue.length > 0) {
        const chunk = queue.shift();
        if (chunk) yield chunk;
      }
      if (done) break;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
    if (failure) throw failure;
  }
}
