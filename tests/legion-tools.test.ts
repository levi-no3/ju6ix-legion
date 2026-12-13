import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { ToolRegistry } from "../src/legion/tools/index.js";
import { createRegistryExecutor, registerLegacyTools, type LegionTool } from "../src/legion/tools/index.js";
import { SessionStore } from "../src/legion/session/index.js";
import { readFileTool, writeFileTool } from "../src/tools/fs.js";
import type { ToolCallBlock } from "../src/legion/llm/index.js";

test("tool registry registers, executes, rejects duplicates, and disposes", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  let calls = 0;
  const echo: LegionTool = {
    name: "echo",
    description: "Echo text",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(input) {
      calls++;
      return { content: String((input as { text?: unknown }).text ?? "") };
    },
  };
  const dispose = registry.register(echo);
  assert.equal(registry.list().length, 1);
  assert.equal(registry.schemas()[0]?.name, "echo");
  const session = await new SessionStore().create({ cwd: process.cwd() });
  const result = await registry.execute("echo", { text: "hi" }, {
    session,
    cwd: process.cwd(),
    signal: new AbortController().signal,
  });
  assert.equal(result.content, "hi");
  assert.equal(calls, 1);
  assert.throws(() => registry.register(echo), /already registered/);
  dispose();
  assert.equal(registry.list().length, 0);
  await fiber.dispose();
  await ctx.dispose();
});

test("legacy filesystem tools adapt into the Legion registry", async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-legion-tools-"));
  t.after(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  registerLegacyTools(registry, [writeFileTool, readFileTool], { cwd: workspace });
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: workspace });
  const signal = new AbortController().signal;
  const write = await registry.execute("write_file", { path: "note.txt", content: "hello" }, {
    session,
    cwd: workspace,
    signal,
  });
  assert.equal(write.isError, undefined);
  assert.equal(await fs.readFile(path.join(workspace, "note.txt"), "utf8"), "hello");
  const read = await registry.execute("read_file", { path: "note.txt" }, {
    session,
    cwd: workspace,
    signal,
  });
  assert.match(read.content, /hello/);
  await fiber.dispose();
  await ctx.dispose();
});

test("registry executor validates JSON and forwards results", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  registry.register({
    name: "echo",
    description: "Echo",
    parameters: { type: "object", properties: {} },
    async execute(input) {
      return { content: String((input as { text?: unknown }).text ?? "") };
    },
  });
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: process.cwd() });
  const executor = createRegistryExecutor(registry);
  const call: ToolCallBlock = { type: "tool-call", id: "call_1", name: "echo", arguments: '{"text":"ok"}' };
  const result = await executor(call, { session, signal: new AbortController().signal });
  assert.equal(result.content, "ok");
  const invalid = await executor(
    { ...call, arguments: "not json" },
    { session, signal: new AbortController().signal },
  );
  assert.equal(invalid.isError, true);
  await fiber.dispose();
  await ctx.dispose();
});

test("registry executor requires approval and caches scoped grants", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  let calls = 0;
  let prompts = 0;
  registry.register({
    name: "guarded",
    description: "Guarded",
    parameters: { type: "object", properties: {} },
    approval: () => ({ required: true, scope: "group", scopeLabel: "guarded group" }),
    async execute() {
      calls++;
      return { content: "ran" };
    },
  });
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: process.cwd() });
  const executor = createRegistryExecutor(registry, {
    approve: async () => {
      prompts++;
      return "always" as const;
    },
  });
  const call: ToolCallBlock = { type: "tool-call", id: "call_1", name: "guarded", arguments: "{}" };
  const signal = new AbortController().signal;
  assert.equal((await executor(call, { session, signal })).content, "ran");
  assert.equal((await executor(call, { session, signal })).content, "ran");
  assert.equal(calls, 2);
  assert.equal(prompts, 1);
  await fiber.dispose();
  await ctx.dispose();
});

test("approval fails closed without a handler and yolo still blocks destructive calls", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  let calls = 0;
  registry.register({
    name: "danger",
    description: "Danger",
    parameters: { type: "object", properties: {} },
    approval: () => ({ required: true, force: true, destructive: true, reason: "destructive test" }),
    async execute() {
      calls++;
      return { content: "ran" };
    },
  });
  registry.register({
    name: "normal",
    description: "Normal",
    parameters: { type: "object", properties: {} },
    approval: () => ({ required: true }),
    async execute() {
      calls++;
      return { content: "normal ran" };
    },
  });
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: process.cwd() });
  const signal = new AbortController().signal;
  const denied = await createRegistryExecutor(registry)({ type: "tool-call", id: "d1", name: "danger", arguments: "{}" }, { session, signal });
  assert.equal(denied.isError, true);
  assert.equal(calls, 0);
  let prompts = 0;
  const yolo = createRegistryExecutor(registry, {
    mode: "yolo",
    approve: async () => {
      prompts++;
      return "deny" as const;
    },
  });
  const normal = await yolo({ type: "tool-call", id: "n1", name: "normal", arguments: "{}" }, { session, signal });
  assert.equal(normal.content, "normal ran");
  assert.equal(prompts, 0);
  const danger = await yolo({ type: "tool-call", id: "d2", name: "danger", arguments: "{}" }, { session, signal });
  assert.equal(danger.isError, true);
  assert.equal(prompts, 1);
  await fiber.dispose();
  await ctx.dispose();
});

test("legacy write approval is enforced through the executor", async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-legion-approval-"));
  t.after(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });
  const ctx = new Context();
  const fiber = ctx.plugin(ToolRegistry);
  const registry = fiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  registerLegacyTools(registry, [writeFileTool], { cwd: workspace });
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: workspace });
  let prompts = 0;
  const executor = createRegistryExecutor(registry, {
    cwd: workspace,
    approve: async () => {
      prompts++;
      return "once" as const;
    },
  });
  const result = await executor(
    { type: "tool-call", id: "w1", name: "write_file", arguments: JSON.stringify({ path: "approved.txt", content: "ok" }) },
    { session, signal: new AbortController().signal },
  );
  assert.equal(result.isError, undefined);
  assert.equal(prompts, 1);
  assert.equal(await fs.readFile(path.join(workspace, "approved.txt"), "utf8"), "ok");
  await fiber.dispose();
  await ctx.dispose();
});
