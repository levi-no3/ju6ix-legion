import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { LlmMessage, TokenUsage, ToolSchema } from "./types.js";

export interface TokenMeasurement {
  inputTokens: number;
  messageTokens: number;
  toolTokens: number;
  totalTokens: number;
}

export interface ContextPressure {
  pressureTokens: number;
  contextWindow: number;
  ratio: number;
}

export function usageTokens(usage: TokenUsage): number {
  return (
    usage.inputTokens +
    (usage.cacheReadTokens ?? 0) +
    (usage.cacheWriteTokens ?? 0) +
    usage.outputTokens
  );
}

export function estimateTextTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}

export function estimateMessageTokens(message: LlmMessage): number {
  let tokens = 4;
  for (const block of message.content) {
    if (block.type === "text" || block.type === "reasoning") tokens += estimateTextTokens(block.text);
    else if (block.type === "tool-call") {
      tokens += estimateTextTokens(block.name) + estimateTextTokens(block.arguments) + 4;
    }
  }
  return tokens;
}

export function estimateToolTokens(tools: readonly ToolSchema[] = []): number {
  if (tools.length === 0) return 0;
  return estimateTextTokens(JSON.stringify(tools)) + 8;
}

export class TokenUsageLedger {
  private inputTokens = 0;
  private outputTokens = 0;
  private cacheReadTokens = 0;
  private cacheWriteTokens = 0;
  private reasoningTokens = 0;

  add(usage: TokenUsage): void {
    this.inputTokens += usage.inputTokens;
    this.outputTokens += usage.outputTokens;
    this.cacheReadTokens += usage.cacheReadTokens ?? 0;
    this.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
    this.reasoningTokens += usage.reasoningTokens ?? 0;
  }

  get totalTokens(): number {
    return this.inputTokens + this.outputTokens + this.cacheReadTokens + this.cacheWriteTokens;
  }

  snapshot(): Required<TokenUsage> {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      cacheReadTokens: this.cacheReadTokens,
      cacheWriteTokens: this.cacheWriteTokens,
      reasoningTokens: this.reasoningTokens,
      totalTokens: this.totalTokens,
    };
  }

  reset(): void {
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.cacheReadTokens = 0;
    this.cacheWriteTokens = 0;
    this.reasoningTokens = 0;
  }
}

export class TokenMeter extends Service {
  static provide = "tokenMeter";

  constructor(ctx: Context) {
    super(ctx);
  }

  estimateMessage(message: LlmMessage): number {
    return estimateMessageTokens(message);
  }

  estimateText(text: string): number {
    return estimateTextTokens(text);
  }

  measure(messages: readonly LlmMessage[], tools: readonly ToolSchema[] = []): TokenMeasurement {
    const messageTokens = messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
    const toolTokens = estimateToolTokens(tools);
    const inputTokens = messageTokens + toolTokens;
    return {
      inputTokens,
      messageTokens,
      toolTokens,
      totalTokens: inputTokens,
    };
  }

  contextPressure(
    measurement: TokenMeasurement | number,
    contextWindow: number,
  ): ContextPressure {
    const pressureTokens = typeof measurement === "number" ? measurement : measurement.totalTokens;
    const safeWindow = Math.max(1, contextWindow);
    return {
      pressureTokens,
      contextWindow: safeWindow,
      ratio: pressureTokens / safeWindow,
    };
  }
}
