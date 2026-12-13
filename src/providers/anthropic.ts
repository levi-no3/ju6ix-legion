import { clampMaxTokens } from "../config.js";
import type {
  ChatRequest,
  Message,
  Provider,
  ProviderResult,
  StreamHandlers,
  ToolCall,
  Usage,
} from "../types.js";
import { fetchWithRetry, requestSignal, versionedAiUrl } from "./http.js";
import { parseSSE } from "./sse.js";

interface AnthropicToolBlock {
  id: string;
  name: string;
  json: string;
  initialInput: unknown;
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return {};
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function toAnthropicMessages(messages: Message[]): Array<Record<string, unknown>> {
  const output: Array<Record<string, unknown>> = [];
  let toolResults: unknown[] = [];

  const flushToolResults = (): void => {
    if (toolResults.length > 0) {
      output.push({ role: "user", content: toolResults });
      toolResults = [];
    }
  };

  for (const message of messages) {
    if (message.role === "tool") {
      toolResults.push({
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      });
      continue;
    }

    flushToolResults();
    if (message.role === "user") {
      if (message.images && message.images.length > 0) {
        const blocks: Array<Record<string, unknown>> = [];
        if (message.content) blocks.push({ type: "text", text: message.content });
        for (const image of message.images) {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: image.mimeType,
              data: image.data,
            },
          });
        }
        output.push({ role: "user", content: blocks });
      } else {
        output.push({ role: "user", content: message.content || " " });
      }
      continue;
    }

    const blocks: unknown[] = [];
    if (message.content) blocks.push({ type: "text", text: message.content });
    for (const call of message.toolCalls ?? []) {
      blocks.push({
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: parseObject(call.arguments),
      });
    }
    if (blocks.length === 0) blocks.push({ type: "text", text: "(no content)" });
    output.push({ role: "assistant", content: blocks });
  }

  flushToolResults();
  return output;
}

export class AnthropicProvider implements Provider {
  readonly name = "anthropic" as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: { baseUrl: string; apiKey: string }) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
  }

  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "anthropic-version": "2023-06-01",
    };
    if (this.apiKey) headers["x-api-key"] = this.apiKey;

    const response = await fetchWithRetry(
      versionedAiUrl(this.baseUrl, "/messages"),
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: request.model,
          system: request.system,
          messages: toAnthropicMessages(request.messages),
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters,
          })),
          max_tokens: clampMaxTokens(request.maxTokens, request.model),
          temperature: request.temperature,
          stream: true,
        }),
      },
      requestSignal(request.signal),
    );

    if (!response.body) throw new Error("The provider returned an empty response body.");
    const contentType = response.headers.get("content-type") ?? "";

    if (contentType.includes("application/json")) {
      const data = (await response.json()) as {
        content?: Array<Record<string, unknown>>;
        usage?: Record<string, unknown>;
        stop_reason?: string;
        error?: { message?: string };
      };
      if (data.error) throw new Error(data.error.message ?? "request failed");
      let content = "";
      const toolCalls: ToolCall[] = [];
      for (const block of data.content ?? []) {
        if (block.type === "text" && typeof block.text === "string") {
          content += block.text;
          handlers.onText(block.text);
        } else if (block.type === "tool_use") {
          toolCalls.push({
            id: typeof block.id === "string" ? block.id : `call_${toolCalls.length}`,
            name: typeof block.name === "string" ? block.name : "",
            arguments: JSON.stringify(block.input ?? {}),
          });
        }
      }
      const inputTokens = numberOrUndefined(data.usage?.input_tokens);
      const outputTokens = numberOrUndefined(data.usage?.output_tokens);
      return {
        content,
        toolCalls,
        usage:
          inputTokens === undefined && outputTokens === undefined
            ? undefined
            : { inputTokens, outputTokens },
        finishReason: data.stop_reason,
      };
    }

    let content = "";
    let finishReason: string | undefined;
    let usage: Usage | undefined;
    const toolBlocks = new Map<number, AnthropicToolBlock>();

    for await (const event of parseSSE(response.body)) {
      if (!event.data) continue;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        continue;
      }
      if (!payload || typeof payload !== "object") continue;
      const data = payload as {
        type?: string;
        index?: number;
        content_block?: Record<string, unknown>;
        delta?: Record<string, unknown>;
        message?: {
          usage?: Record<string, unknown>;
          stop_reason?: string;
        };
        usage?: Record<string, unknown>;
        error?: { message?: string };
      };

      if (data.type === "error") {
        throw new Error(data.error?.message ?? "request failed");
      }
      if (data.type === "message_start") {
        const inputTokens = numberOrUndefined(data.message?.usage?.input_tokens);
        if (inputTokens !== undefined) usage = { ...(usage ?? {}), inputTokens };
      } else if (data.type === "content_block_start" && typeof data.index === "number") {
        const block = data.content_block ?? {};
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          content += block.text;
          handlers.onText(block.text);
        } else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking) {
          handlers.onReasoning?.(block.thinking);
        } else if (block.type === "tool_use") {
          toolBlocks.set(data.index, {
            id: typeof block.id === "string" ? block.id : `call_${data.index}`,
            name: typeof block.name === "string" ? block.name : "",
            json: "",
            initialInput: block.input,
          });
        }
      } else if (data.type === "content_block_delta" && typeof data.index === "number") {
        const delta = data.delta ?? {};
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          content += delta.text;
          handlers.onText(delta.text);
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const block = toolBlocks.get(data.index);
          if (block) block.json += delta.partial_json;
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          handlers.onReasoning?.(delta.thinking);
        }
      } else if (data.type === "message_delta") {
        if (typeof data.delta?.stop_reason === "string") finishReason = data.delta.stop_reason;
        const outputTokens = numberOrUndefined(data.usage?.output_tokens);
        if (outputTokens !== undefined) usage = { ...(usage ?? {}), outputTokens };
      }
    }

    const toolCalls: ToolCall[] = [];
    for (const [, block] of [...toolBlocks.entries()].sort((a, b) => a[0] - b[0])) {
      if (!block.name) continue;
      const json = block.json.trim();
      const hasInput =
        block.initialInput !== null &&
        typeof block.initialInput === "object" &&
        Object.keys(block.initialInput).length > 0;
      const argumentsText = json || (hasInput ? JSON.stringify(block.initialInput) : "{}");
      toolCalls.push({ id: block.id, name: block.name, arguments: argumentsText });
    }

    return { content, toolCalls, usage, finishReason };
  }
}
