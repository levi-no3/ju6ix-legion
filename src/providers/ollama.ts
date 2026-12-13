import type {
  ChatRequest,
  Message,
  Provider,
  ProviderResult,
  StreamHandlers,
  ToolCall,
  Usage,
} from "../types.js";
import { fetchWithRetry, requestSignal } from "./http.js";
import { parseNDJSON } from "./sse.js";

function parseArguments(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function argumentsText(value: unknown): string {
  if (typeof value === "string") return value || "{}";
  if (value === undefined || value === null) return "{}";
  return JSON.stringify(value);
}

function parseArgumentsText(text: string): Record<string, unknown> {
  try {
    return parseArguments(JSON.parse(text || "{}"));
  } catch {
    return {};
  }
}

export function toOllamaMessages(system: string, messages: Message[]): Array<Record<string, unknown>> {
  const output: Array<Record<string, unknown>> = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "user") {
      const converted: Record<string, unknown> = { role: "user", content: message.content };
      if (message.images && message.images.length > 0) {
        converted.images = message.images.map((image) => image.data);
      }
      output.push(converted);
    } else if (message.role === "assistant") {
      const converted: Record<string, unknown> = {
        role: "assistant",
        content: message.content || "",
      };
      if (message.toolCalls && message.toolCalls.length > 0) {
        converted.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          function: {
            name: call.name,
            arguments: parseArgumentsText(call.arguments),
          },
        }));
      }
      output.push(converted);
    } else {
      output.push({
        role: "tool",
        tool_name: message.name,
        content: message.content,
      });
    }
  }
  return output;
}

interface OllamaToolCall {
  id?: unknown;
  function?: {
    name?: unknown;
    arguments?: unknown;
  };
}

export class OllamaProvider implements Provider {
  readonly name = "ollama" as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: { baseUrl: string; apiKey: string }) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
  }

  private endpoint(): string {
    const base = this.baseUrl.trim().replace(/\/+$/, "");
    return /\/api$/i.test(base) ? `${base}/chat` : `${base}/api/chat`;
  }

  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const response = await fetchWithRetry(
      this.endpoint(),
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: request.model,
          messages: toOllamaMessages(request.system, request.messages),
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
          stream: true,
          keep_alive: "30m",
          options: {
            temperature: request.temperature,
            num_predict: request.maxTokens,
            num_ctx: request.contextWindow,
          },
        }),
      },
      requestSignal(request.signal),
    );

    if (!response.body) throw new Error("The provider returned an empty response body.");
    const contentType = response.headers.get("content-type") ?? "";

    const consume = (
      payload: {
        message?: { content?: unknown; thinking?: unknown; tool_calls?: unknown };
        done?: boolean;
        done_reason?: string;
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      },
      state: { content: string; finishReason?: string; usage?: Usage; toolCalls: ToolCall[]; seen: Set<string> },
    ): void => {
      if (payload.error) throw new Error(payload.error);
      const message = payload.message;
      if (message) {
        if (typeof message.content === "string" && message.content) {
          state.content += message.content;
          handlers.onText(message.content);
        }
        if (typeof message.thinking === "string" && message.thinking && handlers.onReasoning) {
          handlers.onReasoning(message.thinking);
        }
        if (Array.isArray(message.tool_calls)) {
          for (const raw of message.tool_calls as OllamaToolCall[]) {
            if (!raw || typeof raw !== "object") continue;
            const name = typeof raw.function?.name === "string" ? raw.function.name : "";
            if (!name) continue;
            const args = argumentsText(raw.function?.arguments);
            const id =
              typeof raw.id === "string" && raw.id
                ? raw.id
                : `call_${state.toolCalls.length + 1}`;
            const key = `${id}|${name}|${args}`;
            if (state.seen.has(key)) continue;
            state.seen.add(key);
            state.toolCalls.push({ id, name, arguments: args });
          }
        }
      }
      if (payload.done) {
        if (payload.done_reason) state.finishReason = payload.done_reason;
        const inputTokens = typeof payload.prompt_eval_count === "number" ? payload.prompt_eval_count : undefined;
        const outputTokens = typeof payload.eval_count === "number" ? payload.eval_count : undefined;
        if (inputTokens !== undefined || outputTokens !== undefined) {
          state.usage = { inputTokens, outputTokens };
        }
      }
    };

    const state: {
      content: string;
      finishReason?: string;
      usage?: Usage;
      toolCalls: ToolCall[];
      seen: Set<string>;
    } = { content: "", toolCalls: [], seen: new Set() };

    if (contentType.includes("application/json")) {
      consume((await response.json()) as Parameters<typeof consume>[0], state);
      return {
        content: state.content,
        toolCalls: state.toolCalls,
        usage: state.usage,
        finishReason: state.finishReason,
      };
    }

    for await (const line of parseNDJSON(response.body)) {
      let payload: unknown;
      try {
        payload = JSON.parse(line);
      } catch {
        continue;
      }
      if (!payload || typeof payload !== "object") continue;
      consume(payload as Parameters<typeof consume>[0], state);
    }

    return {
      content: state.content,
      toolCalls: state.toolCalls,
      usage: state.usage,
      finishReason: state.finishReason,
    };
  }
}
