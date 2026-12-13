import type { LlmMessage, ToolSchema } from "../llm/types.js";
import {
  estimateMessageTokens,
  estimateToolTokens,
  estimateTextTokens,
} from "../llm/token-meter.js";

export interface ContextBuildInput {
  system: string;
  messages: readonly LlmMessage[];
  tools: readonly ToolSchema[];
  contextWindow: number;
  maxTokens: number;
}

export interface BuiltContext {
  system: string;
  messages: LlmMessage[];
  tools: ToolSchema[];
  estimatedTokens: number;
  budget: number;
  droppedMessages: number;
  truncated: boolean;
}

export interface ContextBuilderOptions {
  safetyMultiplier?: number;
  minimumBudget?: number;
  toolInlineLimit?: number;
}

const NOTE = "... [truncated to fit context window]";

function cloneMessages(messages: readonly LlmMessage[]): LlmMessage[] {
  return messages.map((message) => ({
    ...message,
    content: message.content.map((block) => ({ ...block })),
  }));
}

function textLength(message: LlmMessage): number {
  return message.content
    .filter((block) => block.type === "text" || block.type === "reasoning")
    .reduce((total, block) => total + block.text.length, 0);
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const head = Math.max(0, maxChars - 200);
  return `${value.slice(0, head)}\n${NOTE}\n${value.slice(-120)}`;
}

function truncateMessage(message: LlmMessage, maxChars: number): LlmMessage {
  let remaining = maxChars;
  const content = message.content.map((block) => {
    if (block.type !== "text" && block.type !== "reasoning") return block;
    if (remaining <= 0) return { ...block, text: NOTE };
    const text = truncateText(block.text, remaining);
    remaining -= text.length;
    return { ...block, text };
  });
  return { ...message, content };
}

export class ContextBuilder {
  private readonly safety: number;
  private readonly minimumBudget: number;
  private readonly toolInlineLimit: number;

  constructor(options: ContextBuilderOptions = {}) {
    this.safety = Math.max(1, options.safetyMultiplier ?? 1.15);
    this.minimumBudget = Math.max(1, options.minimumBudget ?? 1024);
    this.toolInlineLimit = Math.max(1000, options.toolInlineLimit ?? 16_000);
  }

  build(input: ContextBuildInput): BuiltContext {
    const budget = input.contextWindow - input.maxTokens;
    if (budget < this.minimumBudget) {
      throw new Error(
        `context_window_exceeded: input budget is ${budget} tokens, below the ${this.minimumBudget}-token minimum.`,
      );
    }
    const fixed = estimateTextTokens(input.system) + estimateToolTokens(input.tools);
    let messages = cloneMessages(input.messages);
    const originalCount = messages.length;
    let truncated = false;

    const estimate = (): number =>
      Math.ceil((fixed + messages.reduce((total, message) => total + estimateMessageTokens(message), 0)) * this.safety);
    const fits = (): boolean => estimate() <= budget;

    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      if (message.role === "tool" && textLength(message) > this.toolInlineLimit) {
        messages[index] = truncateMessage(message, this.toolInlineLimit);
        truncated = true;
      }
    }

    while (!fits()) {
      const toolIndex = messages.findIndex(
        (message) => message.role === "tool" && textLength(message) > 700,
      );
      if (toolIndex >= 0) {
        messages[toolIndex] = truncateMessage(messages[toolIndex], 700);
        truncated = true;
        continue;
      }
      const userIndices = messages
        .map((message, index) => (message.role === "user" ? index : -1))
        .filter((index) => index >= 0);
      if (userIndices.length > 1) {
        messages = messages.slice(userIndices[1]);
        continue;
      }
      let largest = -1;
      let largestLength = 0;
      for (let index = 0; index < messages.length; index++) {
        const length = textLength(messages[index]);
        if (length > largestLength) {
          largest = index;
          largestLength = length;
        }
      }
      if (largest < 0 || largestLength <= 300) break;
      messages[largest] = truncateMessage(messages[largest], 300);
      truncated = true;
    }

    const estimatedTokens = estimate();
    if (estimatedTokens > budget) {
      throw new Error(
        `context_window_exceeded: needed ${estimatedTokens} tokens, available ${budget} after trimming. Compact the session or increase the context window.`,
      );
    }
    return {
      system: input.system,
      messages,
      tools: [...input.tools],
      estimatedTokens,
      budget,
      droppedMessages: originalCount - messages.length,
      truncated,
    };
  }
}
