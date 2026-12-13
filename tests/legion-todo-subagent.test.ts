import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "../src/legion/kernel/index.js";
import { createRegistryExecutor, registerLegacyTools, ToolRegistry, todoWriteTool } from "../src/legion/tools/index.js";
import { SessionProjectionRegistry, SessionStore, todoProjection } from "../src/legion/session/index.js";
import { LegionSubagentService } from "../src/legion/agent/index.js";
import { spawnAgentTool, waitAgentsTool } from "../src/tools/subagents.js";
import { LlmAdapter, LlmRuntime, type GenerateOptions, type LlmModelInfo, type StreamChunk } from "../src/legion/llm/index.js";

class EchoAdapter extends LlmAdapter {
  async listModels(provider: string): Promise<LlmModelInfo[]> {
    return [{ id: "fake", provider, contextWindow: 32_000, maxOutputTokens: 4_096 }];
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1);
    const text = last && last.content[0]?.type === "text" ? last.content[0].text : "";
    yield { type: "text-delta", text: `echo:${text}` };
    yield { type: "finish", reason: "stop" };
  }
}

test("todo_write stores a plan event and projects it", async () => {
  const ctx = new Context();
  const registryFiber = ctx.plugin(ToolRegistry);
  const registry = registryFiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  registry.register(todoWriteTool);
  const sessions = new SessionStore();
  const session = await sessions.create({ cwd: process.cwd() });
  const result = await registry.execute("todo_write", {
    todos: [
      { content: "write tests", status: "completed" },
      { content: "ship", status: "in_progress" },
    ],
  }, {
    session,
    cwd: process.cwd(),
    signal: new AbortController().signal,
    sessions,
  });
  assert.match(result.content, /\[x\] write tests/);
  assert.match(result.content, /\[~\] ship/);
  const event = session.log.all().find((entry) => entry.type === "todo/update");
  assert.ok(event);
  const projects = new SessionProjectionRegistry();
  projects.register(todoProjection);
  const state = projects.stateOf<{ todos: Array<{ content: string }> }>(session, "todos");
  assert.equal(state.todos[0]?.content, "write tests");
  await registryFiber.dispose();
  await ctx.dispose();
});

test("Legion subagent service drives a child agent and reports its result", async () => {
  const ctx = new Context();
  const llmFiber = ctx.plugin(LlmRuntime);
  const llm = llmFiber.ctx.get<LlmRuntime>("llm");
  assert.ok(llm);
  llm.registerAdapter("fake", new EchoAdapter());
  const sessions = new SessionStore();
  const service = new LegionSubagentService({
    sessions,
    llm,
    cwd: process.cwd(),
    agentOptions: { provider: "fake", model: "fake" },
    maxActive: 2,
  });
  const spawned = service.spawn({ prompt: "hello", label: "Scout" });
  assert.equal(spawned.status, "running");
  const [finished] = await service.wait([spawned.id], 5000);
  assert.equal(finished.status, "completed");
  assert.equal(finished.label, "Scout");
  assert.equal(finished.result, "echo:hello");
  assert.equal(service.list().length, 1);
  await llmFiber.dispose();
  await ctx.dispose();
});

test("legacy subagent tools run through the approval-aware registry executor", async () => {
  const ctx = new Context();
  const llmFiber = ctx.plugin(LlmRuntime);
  const llm = llmFiber.ctx.get<LlmRuntime>("llm");
  assert.ok(llm);
  llm.registerAdapter("fake", new EchoAdapter());
  const sessions = new SessionStore();
  const service = new LegionSubagentService({
    sessions,
    llm,
    cwd: process.cwd(),
    agentOptions: { provider: "fake", model: "fake" },
  });
  const registryFiber = ctx.plugin(ToolRegistry);
  const registry = registryFiber.ctx.get<ToolRegistry>("tools");
  assert.ok(registry);
  registerLegacyTools(registry, [spawnAgentTool, waitAgentsTool], { cwd: process.cwd() });
  const parent = await sessions.create({ cwd: process.cwd() });
  const executor = createRegistryExecutor(registry, { subagents: service, cwd: process.cwd() });
  const signal = new AbortController().signal;
  const spawned = await executor(
    { type: "tool-call", id: "s1", name: "spawn_agent", arguments: JSON.stringify({ prompt: "hello", label: "Scout" }) },
    { session: parent, signal },
  );
  assert.match(spawned.content, /Started subagent/);
  const id = service.list()[0]?.id;
  assert.ok(id);
  const waited = await executor(
    { type: "tool-call", id: "s2", name: "wait_agents", arguments: JSON.stringify({ ids: [id], timeout_ms: 5000 }) },
    { session: parent, signal },
  );
  assert.match(waited.content, /echo:hello/);
  await registryFiber.dispose();
  await llmFiber.dispose();
  await ctx.dispose();
});
