import type { SessionData, Message as LegacyMessage, ProviderName } from "../../types.js";
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
} from "../llm/messages.js";
import type { ContentBlock, LlmMessage } from "../llm/types.js";
import { asSessionId } from "../kernel/brand.js";
import { SessionLog } from "./log.js";
import type { Session } from "./session.js";
import type { SessionEvent, SessionHeader } from "./types.js";
import { SESSION_FORMAT_VERSION } from "./types.js";

export const SESSION_CONFIG_EVENT = "session/config";
export const SESSION_TODOS_EVENT = "session/todos";

export interface LegacySessionConfig {
  provider: ProviderName;
  model: string;
}

export interface MigratedLegacySession {
  header: SessionHeader;
  events: SessionEvent[];
}

function textBlocks(message: LegacyMessage): ContentBlock[] {
  if (message.role === "tool") return [{ type: "text", text: message.content }];
  if (message.role === "assistant") {
    const blocks: ContentBlock[] = message.content
      ? [{ type: "text", text: message.content }]
      : [];
    for (const call of message.toolCalls ?? []) {
      blocks.push({
        type: "tool-call",
        id: call.id,
        name: call.name,
        arguments: call.arguments,
      });
    }
    return blocks;
  }
  const blocks: ContentBlock[] = [];
  if (message.content) blocks.push({ type: "text", text: message.content });
  for (const image of message.images ?? []) {
    blocks.push({
      type: "text",
      text: `[image${image.name ? `: ${image.name}` : ""} (${image.mimeType})]`,
    });
  }
  return blocks;
}

export function legacyMessageToLlm(message: LegacyMessage): LlmMessage {
  if (message.role === "tool") {
    return createToolResultMessage(message.toolCallId, message.name, message.content, {
      isError: message.isError,
    });
  }
  if (message.role === "assistant") {
    return createAssistantMessage(textBlocks(message));
  }
  return createUserMessage(textBlocks(message));
}

export function llmMessageToLegacy(message: LlmMessage): LegacyMessage | null {
  const text = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  if (message.role === "tool") {
    return {
      role: "tool",
      toolCallId: message.toolCallId ?? "",
      name: message.name ?? "tool",
      content: text,
      ...(message.isError === undefined ? {} : { isError: message.isError }),
    };
  }
  if (message.role === "assistant") {
    const toolCalls = message.content
      .filter((block) => block.type === "tool-call")
      .map((block) => ({
        id: block.id,
        name: block.name,
        arguments: block.arguments,
      }));
    return {
      role: "assistant",
      content: text,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }
  if (message.role === "user") return { role: "user", content: text };
  return null;
}

function baseTime(data: SessionData): number {
  const parsed = Date.parse(data.updatedAt || data.createdAt);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export function legacySessionToEvents(data: SessionData, now = baseTime(data)): MigratedLegacySession {
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id: asSessionId(data.id),
    createdAt: Date.parse(data.createdAt) || now,
    cwd: data.cwd,
    title: data.title,
  };
  const log = new SessionLog();
  let time = now;
  log.append(SESSION_CONFIG_EVENT, { provider: data.provider, model: data.model }, time++);
  log.append(SESSION_TODOS_EVENT, { todos: data.todos }, time++);
  for (const message of data.messages) {
    const type =
      message.role === "user"
        ? "user/message"
        : message.role === "assistant"
          ? "assistant/message"
          : "tool/result";
    log.append(type, { message: legacyMessageToLlm(message) }, time++);
  }
  return { header, events: [...log.all()] };
}

export function legacySessionFromSession(data: Session, fallback: Partial<SessionData> = {}): SessionData {
  const config = [...data.log.all()]
    .reverse()
    .find((event) => event.type === SESSION_CONFIG_EVENT)?.data as LegacySessionConfig | undefined;
  const todos = [...data.log.all()]
    .reverse()
    .find((event) => event.type === SESSION_TODOS_EVENT)?.data as { todos?: SessionData["todos"] } | undefined;
  const messages = data
    .messages()
    .map(llmMessageToLegacy)
    .filter((message): message is LegacyMessage => message !== null);
  const last = data.log.all().at(-1);
  return {
    id: data.id,
    title: data.header.title ?? fallback.title ?? "",
    cwd: data.header.cwd ?? fallback.cwd ?? process.cwd(),
    createdAt: new Date(data.header.createdAt).toISOString(),
    updatedAt: new Date(last?.time ?? data.header.createdAt).toISOString(),
    provider: config?.provider ?? fallback.provider ?? "openai",
    model: config?.model ?? fallback.model ?? "",
    messages,
    todos: todos?.todos ?? fallback.todos ?? [],
  };
}

export function migrateLegacySession(raw: unknown): MigratedLegacySession {
  if (!raw || typeof raw !== "object") throw new Error("Legacy session must be a JSON object.");
  const data = raw as Partial<SessionData>;
  if (typeof data.id !== "string" || !Array.isArray(data.messages)) {
    throw new Error("Legacy session is missing an id or messages array.");
  }
  return legacySessionToEvents({
    id: data.id,
    title: data.title ?? "Imported session",
    cwd: data.cwd ?? process.cwd(),
    createdAt: data.createdAt ?? new Date().toISOString(),
    updatedAt: data.updatedAt ?? new Date().toISOString(),
    provider: (data.provider ?? "openai") as ProviderName,
    model: data.model ?? "",
    messages: data.messages as LegacyMessage[],
    todos: Array.isArray(data.todos) ? data.todos : [],
  });
}
