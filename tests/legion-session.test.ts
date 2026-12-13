import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asSessionId } from "../src/legion/kernel/index.js";
import type { SessionData } from "../src/types.js";
import { createAssistantMessage, createToolResultMessage, createUserMessage } from "../src/legion/llm/index.js";
import {
  SessionJournal,
  SessionLog,
  SessionProjectionRegistry,
  SessionStore,
  sessionEventCountProjection,
  toolHistoryProjection,
  legacySessionFromSession,
  migrateSessionSnapshot,
} from "../src/legion/session/index.js";

test("event log sequences events and notifies observers", () => {
  const log = new SessionLog();
  const received: number[] = [];
  const dispose = log.subscribe((event) => received.push(event.seq));
  const first = log.append("session/title", { title: "First" });
  const second = log.append("user/message", { text: "hello" }, 42);
  assert.equal(first.seq, 0);
  assert.equal(second.seq, 1);
  assert.equal(log.seq, 2);
  assert.deepEqual(received, [0, 1]);
  assert.equal(log.eventAt(1)?.time, 42);
  dispose();
  log.append("session/title", { title: "Second" });
  assert.deepEqual(received, [0, 1]);
});

test("session store persists JSONL, reloads, and projects", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-legion-session-"));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const projections = new SessionProjectionRegistry();
  projections.register(sessionEventCountProjection);
  projections.register({
    key: "lastTitle",
    init: () => "",
    apply: (state, event) =>
      event.type === "session/title" ? String((event.data as { title?: unknown }).title ?? "") : state,
  });
  const store = new SessionStore({ directory, projections });
  const session = await store.create({ cwd: process.cwd(), title: "Initial" });
  await store.append(session, "session/title", { title: "Renamed" });
  await store.append(session, "user/message", { text: "hi" });
  await store.flush();
  assert.equal(projections.stateOf(session, "sessionEventCount"), 2);
  assert.equal(projections.stateOf(session, "lastTitle"), "Renamed");

  const reloadedStore = new SessionStore({ directory, projections });
  const reloaded = await reloadedStore.load(session.id);
  assert.equal(reloaded.seq, 2);
  assert.equal(reloaded.eventAt(0)?.type, "session/title");
  assert.equal(reloadedStore.projection(reloaded, "lastTitle"), "Renamed");
  assert.deepEqual(reloadedStore.list().map((header) => header.id), [session.id]);
  await reloadedStore.delete(session.id);
  await assert.rejects(() => reloadedStore.load(session.id));
});

test("journal rejects malformed sequence and supports multiple appends", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-legion-journal-"));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const journal = new SessionJournal(directory);
  const id = asSessionId("11111111-1111-4111-8111-111111111111");
  await journal.create({ version: 1, id, createdAt: Date.now() });
  await journal.appendMany(id, [
    { seq: 0, time: 1, type: "a", data: {} },
    { seq: 1, time: 2, type: "b", data: {} },
  ]);
  const loaded = await journal.load(id);
  assert.equal(loaded.events.length, 2);
  assert.equal(loaded.events[1].seq, 1);
  const raw = await fs.readFile(journal.eventsPath(id), "utf8");
  assert.equal(raw.trim().split("\n").length, 2);
});

test("surface and tool history replay messages, and forks branch independently", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-legion-fork-"));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const projections = new SessionProjectionRegistry();
  projections.register(toolHistoryProjection);
  const store = new SessionStore({ directory, projections });
  const session = await store.create({ cwd: process.cwd() });
  await store.append(session, "user/message", { message: createUserMessage("read the file") });
  await store.append(session, "assistant/message", {
    message: createAssistantMessage([{ type: "tool-call", id: "call_1", name: "read_file", arguments: "{}" }]),
  });
  await store.append(session, "tool/result", {
    message: createToolResultMessage("call_1", "read_file", "contents"),
  });
  assert.equal(session.messages().length, 3);
  const history = projections.stateOf<{ entries: Array<{ status: string }> }>(session, "toolHistory");
  assert.equal(history.entries[0]?.status, "completed");
  const fork = await store.fork(session, { atSeq: 2, title: "Branch" });
  assert.equal(fork.seq, 2);
  assert.equal(fork.header.parentSession, session.id);
  await store.append(fork, "user/message", { message: createUserMessage("branch only") });
  assert.equal(session.seq, 3);
  assert.equal(fork.seq, 3);
  const reloaded = await new SessionStore({ directory, projections }).load(fork.id);
  assert.equal(reloaded.seq, 3);
  assert.equal(reloaded.header.title, "Branch");
});

test("legacy sessions migrate into the event log and round-trip", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-legacy-session-"));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const legacy: SessionData = {
    id: "22222222-2222-4222-8222-222222222222",
    title: "Legacy chat",
    cwd: process.cwd(),
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:01:00.000Z",
    provider: "openai",
    model: "legacy-model",
    messages: [
      { role: "user", content: "hello" },
      { role: "assistant", content: "checking", toolCalls: [{ id: "call_1", name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: "call_1", name: "read_file", content: "done" },
    ],
    todos: [{ content: "finish", status: "pending" }],
  };
  const migrated = migrateSessionSnapshot(legacy);
  assert.equal(migrated.header.title, "Legacy chat");
  const store = new SessionStore({ directory });
  const session = await store.importSnapshot(legacy);
  assert.equal(session.messages().length, 3);
  const exported = legacySessionFromSession(session);
  assert.equal(exported.provider, "openai");
  assert.equal(exported.model, "legacy-model");
  assert.equal(exported.messages.length, 3);
  assert.equal(exported.todos[0]?.content, "finish");
  await assert.rejects(() => store.importSnapshot({ nope: true }), /neither version 1 nor a legacy/);
});
