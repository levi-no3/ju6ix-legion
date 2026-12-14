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
import {
  isImageContentError,
  modelSupportsImages,
  rememberModelImageSupport,
} from "./capabilities.js";
import { fetchWithRetry, requestSignal, versionedAiUrl } from "./http.js";
import { parseSSE } from "./sse.js";

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        return (part as { text: string }).text;
      }
      return "";
    })
    .join("");
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function usageFrom(value: unknown): Usage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const usage = value as Record<string, unknown>;
  const inputTokens = numberOrUndefined(usage.prompt_tokens) ?? numberOrUndefined(usage.input_tokens);
  const outputTokens = numberOrUndefined(usage.completion_tokens) ?? numberOrUndefined(usage.output_tokens);
  if (inputTokens === undefined && outputTokens === undefined) return undefined;
  return { inputTokens, outputTokens };
}

function appendName(current: string, incoming: string | undefined): string {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming === current) return current;
  if (incoming.startsWith(current)) return incoming;
  return current + incoming;
}

function imagePlaceholder(image: { mimeType: string; name?: string }): string {
  const label = image.name ? `: ${image.name}` : "";
  return `[Image omitted${label} (${image.mimeType}). This model does not accept image input.]`;
}

function hasImages(messages: Message[]): boolean {
  return messages.some((message) => message.role === "user" && (message.images?.length ?? 0) > 0);
}

export function toOpenAIMessages(
  system: string,
  messages: Message[],
  options: { imageSupport?: boolean } = {},
): Array<Record<string, unknown>> {
  const imageSupport = options.imageSupport !== false;
  const output: Array<Record<string, unknown>> = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "user") {
      if (message.images && message.images.length > 0) {
        if (!imageSupport) {
          const notes = message.images.map(imagePlaceholder);
          output.push({
            role: "user",
            content: [message.content, ...notes].filter(Boolean).join("\n\n"),
          });
          continue;
        }
        const parts: Array<Record<string, unknown>> = [];
        if (message.content) parts.push({ type: "text", text: message.content });
        for (const image of message.images) {
          parts.push({
            type: "image_url",
            image_url: {
              url: `data:${image.mimeType};base64,${image.data}`,
            },
          });
        }
        output.push({ role: "user", content: parts });
      } else {
        output.push({ role: "user", content: message.content });
      }
    } else if (message.role === "assistant") {
      const converted: Record<string, unknown> = { role: "assistant", content: message.content };
      if (message.toolCalls && message.toolCalls.length > 0) {
        converted.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        }));
      }
      output.push(converted);
    } else {
      output.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content,
      });
    }
  }
  return output;
}

export class OpenAIProvider implements Provider {
  readonly name = "openai" as const;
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
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const url = versionedAiUrl(this.baseUrl, "/chat/completions");
    const signal = requestSignal(request.signal);
    const maxOutput = clampMaxTokens(request.maxTokens, request.model);
    const attachedImages = hasImages(request.messages);
    let imageSupport = true;
    if (attachedImages) {
      const known = await modelSupportsImages(this.baseUrl, this.apiKey, request.model);
      if (known === false) {
        imageSupport = false;
        handlers.onNotice?.("This model does not accept image input. Attached images were omitted.");
      }
    }
    const bodyBase = {
      model: request.model,
      tools: request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
      ...(this.baseUrl.includes("openrouter.ai") && request.effort
        ? { reasoning: { effort: request.effort } }
        : {}),
      stream: true,
      temperature: request.temperature,
    };
    const send = (key: "max_tokens" | "max_completion_tokens", supportsImages: boolean): Promise<Response> =>
      fetchWithRetry(
        url,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...bodyBase,
            messages: toOpenAIMessages(request.system, request.messages, { imageSupport: supportsImages }),
            [key]: maxOutput,
          }),
        },
        signal,
      );
    const sendWithTokenFallback = async (supportsImages: boolean): Promise<Response> => {
      try {
        return await send("max_tokens", supportsImages);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/max_tokens|max_completion_tokens|unsupported|unknown parameter/i.test(message)) throw error;
        return send("max_completion_tokens", supportsImages);
      }
    };
    let response: Response;
    try {
      response = await sendWithTokenFallback(imageSupport);
    } catch (error) {
      if (!attachedImages || !imageSupport || !isImageContentError(error)) throw error;
      rememberModelImageSupport(this.baseUrl, request.model, false);
      imageSupport = false;
      handlers.onNotice?.("This model does not accept image input. Retrying without the attached images.");
      response = await sendWithTokenFallback(false);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!response.body) throw new Error("The provider returned an empty response body.");

    if (contentType.includes("application/json")) {
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown[] }; finish_reason?: string }>;
        usage?: unknown;
        error?: { message?: string } | string;
      };
      if (data.error) {
        const message = typeof data.error === "string" ? data.error : data.error.message ?? "request failed";
        throw new Error(message);
      }
      const choice = data.choices?.[0];
      const content = textFromContent(choice?.message?.content);
      if (content) handlers.onText(content);
      const toolCalls: ToolCall[] = [];
      for (const raw of choice?.message?.tool_calls ?? []) {
        if (!raw || typeof raw !== "object") continue;
        const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        const name = typeof call.function?.name === "string" ? call.function.name : "";
        if (!name) continue;
        const args =
          typeof call.function?.arguments === "string"
            ? call.function.arguments
            : JSON.stringify(call.function?.arguments ?? {});
        toolCalls.push({
          id: typeof call.id === "string" && call.id ? call.id : `call_${toolCalls.length}`,
          name,
          arguments: args || "{}",
        });
      }
      return {
        content,
        toolCalls,
        usage: usageFrom(data.usage),
        finishReason: choice?.finish_reason,
      };
    }

    let content = "";
    let finishReason: string | undefined;
    let usage: Usage | undefined;
    const pending = new Map<number, PendingToolCall>();

    for await (const event of parseSSE(response.body)) {
      if (event.data === "[DONE]") break;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        continue;
      }
      if (!payload || typeof payload !== "object") continue;
      const data = payload as {
        choices?: Array<{
          delta?: {
            content?: unknown;
            reasoning_content?: unknown;
            reasoning?: unknown;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string | Record<string, unknown> };
            }>;
          };
          finish_reason?: string;
        }>;
        usage?: unknown;
        error?: { message?: string } | string;
      };
      if (data.error) {
        const message = typeof data.error === "string" ? data.error : data.error.message ?? "request failed";
        throw new Error(message);
      }
      if (data.usage) usage = usageFrom(data.usage) ?? usage;
      const choice = data.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        content += delta.content;
        handlers.onText(delta.content);
      }
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning && handlers.onReasoning) {
        handlers.onReasoning(reasoning);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const call of delta.tool_calls) {
          const index = typeof call.index === "number" ? call.index : pending.size;
          let item = pending.get(index);
          if (!item) {
            item = { id: "", name: "", arguments: "" };
            pending.set(index, item);
          }
          if (typeof call.id === "string" && call.id && !item.id) item.id = call.id;
          item.name = appendName(item.name, call.function?.name);
          if (typeof call.function?.arguments === "string") {
            item.arguments += call.function.arguments;
          } else if (call.function?.arguments && typeof call.function.arguments === "object") {
            item.arguments = JSON.stringify(call.function.arguments);
          }
        }
      }
    }

    const toolCalls: ToolCall[] = [];
    for (const [index, item] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
      if (!item.name) continue;
      toolCalls.push({
        id: item.id || `call_${index}`,
        name: item.name,
        arguments: item.arguments || "{}",
      });
    }

    return { content, toolCalls, usage, finishReason };
  }
}
