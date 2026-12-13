import { TOOL_OUTPUT_INLINE_LIMIT } from "./sessions.js";
import type { Message, ToolSchema } from "./types.js";

function spillPointer(content: string): string {
  const match = /Full output: [^\r\n]+/.exec(content);
  return match ? `\n... [${match[0]}]` : "";
}

function trimToolContent(content: string, maxChars: number, note: string): string {
  return `${content.slice(0, maxChars)}\n... [${note}]${spillPointer(content)}`;
}

export interface ContextOptions {
  system: string;
  tools: ToolSchema[];
  contextWindow: number;
  maxTokens: number;
  safetyMultiplier?: number;
}

export const MIN_CONTEXT_BUDGET = 1024;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}

function messageTokens(message: Message): number {
  let total = estimateTokens(message.content) + 8;
  if (message.role === "user" && message.images) {
    total += message.images.length * 800;
  }
  if (message.role === "assistant" && message.toolCalls) {
    for (const call of message.toolCalls) {
      total += estimateTokens(call.name) + estimateTokens(call.arguments) + 12;
    }
  }
  return total;
}

export function estimateMessages(messages: Message[]): number {
  let total = 0;
  for (const message of messages) total += messageTokens(message);
  return total;
}

export function prepareContext(messages: Message[], options: ContextOptions): Message[] {
  const fixed =
    estimateTokens(options.system) +
    estimateTokens(JSON.stringify(options.tools)) +
    150;
  const budget = options.contextWindow - options.maxTokens;
  if (budget < MIN_CONTEXT_BUDGET) {
    throw new Error(
      `context_window_exceeded: input budget is ${budget} tokens, below the ${MIN_CONTEXT_BUDGET}-token minimum. Increase contextWindow or lower maxTokens.`,
    );
  }
  const safety = Math.max(1, options.safetyMultiplier ?? 1.15);
  let working: Message[] = messages.map((message) => ({ ...message }));
  const estimatedUsed = (): number => Math.ceil((fixed + estimateMessages(working)) * safety);
  const fits = (): boolean => estimatedUsed() <= budget;

  for (let index = 0; index < working.length; index++) {
    const message = working[index];
    if (message.role === "tool" && message.content.length > TOOL_OUTPUT_INLINE_LIMIT) {
      working[index] = {
        ...message,
        content: trimToolContent(message.content, 8_000, "tool output trimmed"),
      };
    }
  }

  while (!fits()) {
    const toolIndex = working.findIndex(
      (message) => message.role === "tool" && message.content.length > 1200,
    );
    if (toolIndex >= 0) {
      const message = working[toolIndex];
      if (message.role === "tool") {
        working[toolIndex] = {
          ...message,
          content: trimToolContent(message.content, 700, "tool output trimmed to save context"),
        };
        continue;
      }
    }

    const userIndices: number[] = [];
    for (let index = 0; index < working.length; index++) {
      if (working[index].role === "user") userIndices.push(index);
    }
    if (userIndices.length <= 1) break;
    working = working.slice(userIndices[1]);
  }

  while (!fits()) {
    const order = working
      .map((message, index) => ({ index, length: message.content.length }))
      .sort((a, b) => b.length - a.length);
    const entry = order.find((candidate) => working[candidate.index].content.length > 300);
    if (!entry) break;
    const message = working[entry.index];
    const excess = Math.max(4, (estimatedUsed() - budget) * 4);
    const cut = Math.max(1, Math.min(4_000, excess, message.content.length - 300));
    working[entry.index] = {
      ...message,
      content:
        message.role === "tool"
          ? trimToolContent(message.content, message.content.length - cut, "trimmed to fit context window")
          : `${message.content.slice(0, message.content.length - cut)}\n... [trimmed to fit context window]`,
    };
  }

  if (!fits()) {
    throw new Error(
      `context_window_exceeded: needed ${estimatedUsed()} tokens, available ${budget} after trimming. Compact the session or increase the context window.`,
    );
  }
  return working;
}
