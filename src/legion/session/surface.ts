import type { LlmMessage } from "../llm/types.js";
import type { SessionEvent } from "./types.js";

const MESSAGE_EVENT_ROLES: Record<string, LlmMessage["role"]> = {
  "user/message": "user",
  "assistant/message": "assistant",
  "system/message": "system",
  "developer/message": "developer",
  "tool/result": "tool",
};

export function isSurfaceEvent(event: SessionEvent): boolean {
  return event.type in MESSAGE_EVENT_ROLES;
}

export function deriveEventMessage(event: SessionEvent): LlmMessage | undefined {
  const role = MESSAGE_EVENT_ROLES[event.type];
  if (!role) return undefined;
  const data = event.data as { message?: LlmMessage } | undefined;
  const message = data?.message;
  if (!message || message.role !== role) return undefined;
  return message;
}

export function foldSurface(events: readonly SessionEvent[]): LlmMessage[] {
  const messages: LlmMessage[] = [];
  for (const event of events) {
    const message = deriveEventMessage(event);
    if (message) messages.push(message);
  }
  return messages;
}
