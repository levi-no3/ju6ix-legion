import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "../src/legion/kernel/index.js";
import { messageText, type GenerateOptions, type LlmModelInfo, type StreamChunk } from "../src/legion/llm/index.js";
import { LlmAdapter, LlmRuntime } from "../src/legion/llm/index.js";
import {
  AgentInbox,
  AgentRegistry,
  CoreAgentFactory,
  type AgentToolExecutor,
} from "../src/legion/agent/index.js";
import { SessionStore } from "../src/legion/session/index.js";

class EchoAdapter extends LlmAdapter {
  async listModels(provider: string): Promise<LlmModelInfo[]> {
    return [{ id: "fake-1", provider, contextWindow: 32_000, maxOutputTokens: 4_096 }];
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1);
    yield { type: "text-delta", text: `echo:${last ? messageText(last) : ""}` };
    yield { type: "finish", reason: "stop" };
  }
}

class ToolAdapter extends LlmAdapter {
  async listModels(provider: string): Promise<LlmModelInfo[]> {
    return [{ id: "tool-model", provider, contextWindow: 32_000, maxOutputTokens: 4_096 }];
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1);
    if (last?.role === "user") {
      yield { type: "tool-call", id: "call_1", name: "lookup", arguments: '{"q":"x"}' };
      yield { type: "finish", reason: "tool-calls" };
      return;
    }
    yield { type: "text-delta", text: "lookup complete" };
    yield { type: "finish", reason: "stop" };
  }
}

async function setup() {
  const ctx = new Context();
  const llmFiber = ctx.plugin(LlmRuntime);
  const registryFiber = ctx.plugin(AgentRegistry);
  const llm = llmFiber.ctx.get<LlmRuntime>("llm");
  const registry = registryFiber.ctx.get<AgentRegistry>("agents");
  assert.ok(llm);
  assert.ok(registry);
  const sessions = new SessionStore();
  return { ctx, sessions, llm, registry, llmFiber, registryFiber };
}

test("agent factory and registry drive a session-backed echo agent", async () => {
  const { ctx, sessions, llm, registry, llmFiber, registryFiber } = await setup();
  llm.registerAdapter("fake", new EchoAdapter());
  registry.setFactory(
    new CoreAgentFactory({
      sessions,
      llm,
      defaults: { provider: "fake", model: "fake-1" },
    }),
  );
  const handle = await registry.create({ cwd: process.cwd(), title: "Echo" });
  const result = await handle.agent.run("hello");
  assert.equal(result.ok, true);
  assert.equal(result.reason, "completed");
  assert.equal(handle.agent.session.messages().length, 2);
  assert.equal(handle.agent.session.messages()[1]?.role, "assistant");
  assert.equal(messageText(handle.agent.session.messages()[1]), "echo:hello");
  assert.equal(registry.list().length, 1);
  await handle.dispose();
  assert.equal(sessions.get(handle.agent.session.id), undefined);
  assert.equal(registry.list().length, 0);
  await registryFiber.dispose();
  await llmFiber.dispose();
  await ctx.dispose();
});

test("agent loop executes tool calls and records paired results", async () => {
  const { ctx, sessions, llm, registry, llmFiber, registryFiber } = await setup();
  llm.registerAdapter("tool", new ToolAdapter());
  let called = false;
  const executor: AgentToolExecutor = async (call) => {
    called = true;
    return { content: `result for ${call.name}` };
  };
  registry.setFactory(
    new CoreAgentFactory({
      sessions,
      llm,
      defaults: { provider: "tool", model: "tool-model" },
      executor,
    }),
  );
  const handle = await registry.create({ cwd: process.cwd() });
  const result = await handle.agent.run("look it up");
  assert.equal(result.ok, true);
  assert.equal(called, true);
  const messages = handle.agent.session.messages();
  assert.equal(messages.length, 4);
  assert.deepEqual(
    messages.map((message) => message.role),
    ["user", "assistant", "tool", "assistant"],
  );
  assert.equal(messageText(messages.at(-1)!), "lookup complete");
  await handle.dispose();
  await registryFiber.dispose();
  await llmFiber.dispose();
  await ctx.dispose();
});

test("agent inbox queues and closes cleanly", async () => {
  const inbox = new AgentInbox();
  inbox.push({ kind: "user", text: "one" });
  inbox.push({ kind: "user", text: "two" });
  assert.equal((await inbox.next())?.text, "one");
  assert.equal((await inbox.next())?.text, "two");
  const pending = inbox.next();
  inbox.close();
  assert.equal(await pending, undefined);
  assert.equal(inbox.isClosed, true);
});
