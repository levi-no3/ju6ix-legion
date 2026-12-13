import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isProviderName, sessionsDir } from "./config.js";
import type { Message, ProviderName, SessionData, TodoItem } from "./types.js";

export interface SessionSummary {
  id: string;
  title: string;
  cwd: string;
  updatedAt: string;
  provider: ProviderName;
  model: string;
  messageCount: number;
}

export function createSession(provider: ProviderName, model: string, cwd: string): SessionData {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    title: "New session",
    cwd,
    createdAt: now,
    updatedAt: now,
    provider,
    model,
    messages: [],
    todos: [],
  };
}

function sessionPath(id: string): string {
  return path.join(sessionsDir(), `${id}.json`);
}

export const TOOL_OUTPUT_INLINE_LIMIT = 48_000;

export function toolOutputDir(sessionId: string): string {
  return path.join(sessionsDir(), sessionId, "tool-output");
}

export interface SpilledToolOutput {
  content: string;
  originalChars: number;
  spillPath?: string;
}

export async function spillToolOutput(
  session: SessionData,
  callId: string,
  content: string,
): Promise<SpilledToolOutput> {
  if (content.length <= TOOL_OUTPUT_INLINE_LIMIT) {
    return { content, originalChars: content.length };
  }
  const directory = toolOutputDir(session.id);
  await fs.mkdir(directory, { recursive: true });
  const safeCallId = callId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "tool";
  const spillPath = path.join(directory, `${safeCallId}.txt`);
  await fs.writeFile(spillPath, content, "utf8");
  const head = content.slice(0, 12_000);
  const tail = content.slice(-2_000);
  return {
    content:
      `${head}\n\n... [truncated: showing first 12000 and last 2000 of ${content.length} chars. ` +
      `Full output: ${spillPath}. Re-read with read_file offset/limit.]\n\n${tail}`,
    originalChars: content.length,
    spillPath,
  };
}

function capHistory(messages: Message[]): Message[] {
  if (messages.length <= 800) return messages;
  let start = messages.length - 800;
  while (start < messages.length && messages[start].role !== "user") start++;
  return start < messages.length ? messages.slice(start) : messages.slice(-800);
}

const sessionQueues = new Map<string, Promise<void>>();

function enqueueSession<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = sessionQueues.get(id) ?? Promise.resolve();
  const current = previous.then(task, task);
  const tail = current.then(
    () => undefined,
    () => undefined,
  );
  sessionQueues.set(id, tail);
  void tail.then(() => {
    if (sessionQueues.get(id) === tail) sessionQueues.delete(id);
  });
  return current;
}

export function deleteSession(id: string): Promise<void> {
  return enqueueSession(id, async () => {
    await fs.rm(sessionPath(id), { force: true });
  });
}

async function replaceSessionFile(file: string, json: string): Promise<void> {
  await fs.mkdir(sessionsDir(), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, json, "utf8");
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await fs.rename(temp, file);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY" && code !== "EEXIST") break;
        await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
      }
    }
    await fs.writeFile(file, json, "utf8");
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

export function saveSession(session: SessionData): Promise<void> {
  session.updatedAt = new Date().toISOString();
  session.messages = capHistory(session.messages);
  const file = sessionPath(session.id);
  const json = `${JSON.stringify(session, null, 2)}\n`;
  return enqueueSession(session.id, () => replaceSessionFile(file, json));
}

function repairToolPairs(messages: Message[]): Message[] {
  const output: Message[] = [];
  let pending: Array<{ id: string; name: string }> = [];

  const flush = (): void => {
    for (const call of pending) {
      output.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: "Tool result missing because the session was interrupted.",
        isError: true,
      });
    }
    pending = [];
  };

  for (const message of messages) {
    if (message.role === "assistant") {
      flush();
      output.push(message);
      if (message.toolCalls && message.toolCalls.length > 0) {
        pending = message.toolCalls.map((call) => ({ id: call.id, name: call.name }));
      }
    } else if (message.role === "tool") {
      const index = pending.findIndex((call) => call.id === message.toolCallId);
      if (index === -1) continue;
      pending.splice(index, 1);
      output.push(message);
    } else {
      flush();
      output.push(message);
    }
  }
  flush();
  return output;
}

function normalizeSession(raw: unknown): SessionData | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id) return null;
  if (!isProviderName(value.provider)) return null;
  if (typeof value.model !== "string" || !value.model) return null;
  if (typeof value.cwd !== "string" || !value.cwd) return null;

  const now = new Date().toISOString();
  const messages = Array.isArray(value.messages)
    ? repairToolPairs(
        value.messages.filter((message): message is Message => {
          if (!message || typeof message !== "object") return false;
          const role = (message as { role?: unknown }).role;
          return role === "user" || role === "assistant" || role === "tool";
        }),
      )
    : [];
  const todos = Array.isArray(value.todos)
    ? value.todos.filter((todo): todo is TodoItem => {
        if (!todo || typeof todo !== "object") return false;
        const item = todo as Record<string, unknown>;
        return (
          typeof item.content === "string" &&
          (item.status === "pending" || item.status === "in_progress" || item.status === "completed")
        );
      })
    : [];

  return {
    id: value.id,
    title: typeof value.title === "string" && value.title ? value.title : "Untitled session",
    cwd: value.cwd,
    createdAt: typeof value.createdAt === "string" ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : now,
    provider: value.provider,
    model: value.model,
    messages,
    todos,
  };
}

async function readSessionFile(file: string): Promise<SessionData | null> {
  try {
    const text = await fs.readFile(file, "utf8");
    return normalizeSession(JSON.parse(text));
  } catch {
    return null;
  }
}

export async function loadSession(idOrPrefix: string): Promise<SessionData> {
  const prefix = idOrPrefix.trim();
  if (!prefix) throw new Error("Session id is required.");
  let files: string[];
  try {
    files = await fs.readdir(sessionsDir());
  } catch {
    throw new Error(`No sessions found for "${prefix}".`);
  }
  const matches = files.filter((file) => file.endsWith(".json") && file.slice(0, -5).startsWith(prefix));
  if (matches.length === 0) throw new Error(`No session matches "${prefix}".`);
  if (matches.length > 1) {
    throw new Error(`Session id "${prefix}" is ambiguous. Use a longer id.`);
  }
  const id = matches[0].slice(0, -5);
  const session = await enqueueSession(id, () => readSessionFile(path.join(sessionsDir(), matches[0])));
  if (!session) throw new Error(`Session file ${matches[0]} is invalid.`);
  return session;
}

export async function listSessions(limit = 20): Promise<SessionSummary[]> {
  let files: string[];
  try {
    files = await fs.readdir(sessionsDir());
  } catch {
    return [];
  }
  const summaries: SessionSummary[] = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    const session = await enqueueSession(id, () => readSessionFile(path.join(sessionsDir(), file)));
    if (!session) continue;
    summaries.push({
      id: session.id,
      title: session.title,
      cwd: session.cwd,
      updatedAt: session.updatedAt,
      provider: session.provider,
      model: session.model,
      messageCount: session.messages.length,
    });
  }
  summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return summaries.slice(0, limit);
}

export async function latestSession(cwd?: string): Promise<SessionData | null> {
  let files: string[];
  try {
    files = await fs.readdir(sessionsDir());
  } catch {
    return null;
  }
  const sessions: SessionData[] = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    const session = await enqueueSession(id, () => readSessionFile(path.join(sessionsDir(), file)));
    if (session) sessions.push(session);
  }
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (cwd) {
    const normalized = path.resolve(cwd).toLowerCase();
    return sessions.find((session) => path.resolve(session.cwd).toLowerCase() === normalized) ?? null;
  }
  return sessions[0] ?? null;
}
