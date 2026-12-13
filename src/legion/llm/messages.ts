import { randomUuid } from "../kernel/crypto.js";
import { deepFreeze } from "../kernel/values.js";
import type {
  ContentBlock,
  LlmMessage,
  MessageRole,
  ModelMessageSource,
  TextBlock,
  ToolMessageSource,
} from "./types.js";

function blocksFromContent(content: string | ContentBlock[]): ContentBlock[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return [...content];
}

function createMessage(
  role: MessageRole,
  content: string | ContentBlock[],
  extra: Partial<Omit<LlmMessage, "id" | "role" | "content">> = {},
): LlmMessage {
  return {
    id: randomUuid(),
    role,
    content: blocksFromContent(content),
    ...extra,
  };
}

export function createUserMessage(content: string | ContentBlock[]): LlmMessage {
  return createMessage("user", content);
}

export function createSystemMessage(content: string | ContentBlock[]): LlmMessage {
  return createMessage("system", content);
}

export function createDeveloperMessage(content: string | ContentBlock[]): LlmMessage {
  return createMessage("developer", content);
}

export function createAssistantMessage(
  content: string | ContentBlock[],
  source?: ModelMessageSource,
): LlmMessage {
  return createMessage("assistant", content, source ? { source } : {});
}

export function createToolResultMessage(
  callId: string,
  name: string,
  content: string | ContentBlock[],
  options: { isError?: boolean; source?: ToolMessageSource } = {},
): LlmMessage {
  return createMessage("tool", content, {
    toolCallId: callId,
    name,
    ...(options.isError === undefined ? {} : { isError: options.isError }),
    ...(options.source ? { source: options.source } : {}),
  });
}

export function freezeMessage(message: LlmMessage): LlmMessage {
  return deepFreeze(message);
}

export function messageText(message: LlmMessage): string {
  return message.content
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
}
