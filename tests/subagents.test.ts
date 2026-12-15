import test from "node:test";
import assert from "node:assert/strict";
import { runTurn, type AgentRuntime } from "../src/agent.js";
import type { Settings } from "../src/config.js";
import { createSession } from "../src/sessions.js";
import { SubagentManager } from "../src/subagents.js";
import { spawnAgentTool, waitAgentsTool } from "../src/tools/subagents.js";
import type {
  ChatRequest,
  Provider,
  ProviderResult,
  SessionData,
  StreamHandlers,
  SubagentInfo,
  SubagentService,
  ToolResult,
  Ui,
} from "../src/types.js";

const settings: Settings = {
  provider: "ollama",
  baseUrl: "http://127.0.0.1:11434",
  apiKey: "",
  model: "fake-model",
  contextWindow: 8192,
  temperature: 0,
  maxTokens: 512,
  maxSteps: 5,
  maxSubagents: 8,
  subagentMaxSteps: 24,
  effort: "medium",
  approval: { mode: "ask", allow: [], allowDestructive: false },
  allowOutsideRoots: [],
  allowEntirePc: false,
  allowLocalFetch: false,
};

class NoopUi implements Ui {
  text(): void {}
  reasoning(): void {}
  endAssistant(): void {}
  thinking(): void {}
  stopThinking(): void {}
  toolStart(): void {}
  toolResult(): void {}
  notice(): void {}
  error(): void {}
  async approve() {
    return "deny" as const;
  }
}

class ToolCallingProvider implements Provider {
  readonly name = "ollama" as const;
  requests: ChatRequest[] = [];

  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    this.requests.push(request);
    if (this.requests.length === 1) {
      return {
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "spawn_agent",
            arguments: '{"prompt":"inspect package.json","label":"Scout"}',
          },
        ],
      };
    }
    handlers.onText("done");
    return { content: "done", toolCalls: [] };
  }
}

class FinalProvider implements Provider {
  readonly name = "ollama" as const;
  requests: ChatRequest[] = [];

  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    this.requests.push(request);
    handlers.onText("done");
    return { content: "done", toolCalls: [] };
  }
}

function runtime(
  provider: Provider,
  ui: Ui,
  subagents?: SubagentService,
): AgentRuntime {
  return {
    settings,
    provider,
    ui,
    cwd: process.cwd(),
    signal: new AbortController().signal,
    approvedTools: new Set<string>(),
    saveSession: async () => {},
    subagents,
  };
}

test("subagent manager runs read-only agents and reports results", async () => {
  const emissions: SubagentInfo[][] = [];
  let seenRuntime: AgentRuntime | null = null;
  const manager = new SubagentManager({
    settings,
    cwd: process.cwd(),
    emit: (agents) => emissions.push(agents),
    runner: async (session: SessionData, prompt: string, agentRuntime: AgentRuntime) => {
      seenRuntime = agentRuntime;
      session.messages.push({ role: "assistant", content: `Result for ${prompt}` });
      return { ok: true, aborted: false };
    },
  });

  const info = manager.spawn({ prompt: "inspect package.json", label: "Scout" });
  assert.equal(info.status, "running");
  assert.equal(manager.activeCount(), 1);

  const results = await manager.wait([info.id], 5000);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "completed");
  assert.match(results[0].result ?? "", /Result for inspect package.json/);
  assert.equal(manager.activeCount(), 0);
  assert.ok(emissions.length >= 2);

  assert.ok(seenRuntime);
  const observed = seenRuntime as AgentRuntime;
  assert.equal(observed.allowedTools?.has("read_file"), true);
  assert.equal(observed.allowedTools?.has("write_file"), false);
  assert.equal(observed.allowedTools?.has("shell"), false);
  assert.match(observed.systemPrompt ?? "", /read-only research subagent/);
});

test("subagent manager caps concurrent agents", async () => {
  const pending: Array<() => void> = [];
  const manager = new SubagentManager({
    settings: { ...settings, maxSubagents: 3 },
    cwd: process.cwd(),
    emit: () => {},
    runner: async () => {
      await new Promise<void>((resolve) => pending.push(resolve));
      return { ok: true, aborted: false };
    },
  });

  manager.spawn({ prompt: "one" });
  manager.spawn({ prompt: "two" });
  manager.spawn({ prompt: "three" });
  assert.throws(() => manager.spawn({ prompt: "four" }), /At most 3 subagents/);
  for (const resolve of pending) resolve();
  await manager.wait(undefined, 5000);
  assert.equal(manager.activeCount(), 0);
});

test("agent exposes subagent tools only when a manager is available", async () => {
  const info: SubagentInfo = {
    id: "agent-1",
    label: "Scout",
    prompt: "inspect package.json",
    status: "running",
    startedAt: new Date().toISOString(),
  };
  const service: SubagentService = {
    spawn: () => info,
    wait: async () => [info],
    list: () => [info],
  };
  const withService = new ToolCallingProvider();
  const session = createSession("ollama", "fake-model", process.cwd());
  await runTurn(session, "delegate", runtime(withService, new NoopUi(), service));

  const spawnSchema = withService.requests[0].tools.find((tool) => tool.name === "spawn_agent");
  assert.ok(spawnSchema);
  const toolMessage = withService.requests[1].messages.find((message) => message.role === "tool");
  assert.ok(toolMessage);
  assert.match(toolMessage.content, /Started subagent Scout/);

  const withoutService = new FinalProvider();
  await runTurn(
    createSession("ollama", "fake-model", process.cwd()),
    "no delegation",
    runtime(withoutService, new NoopUi()),
  );
  assert.equal(
    withoutService.requests[0].tools.some((tool) => tool.name === "spawn_agent"),
    false,
  );
});

test("wait tool resolves labels and reports known agents for unknown ids", async () => {
  const info: SubagentInfo = {
    id: "agent-1",
    label: "Scout",
    prompt: "inspect",
    status: "completed",
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    result: "Found it.",
  };
  const waitCalls: Array<string[] | undefined> = [];
  const service: SubagentService = {
    spawn: () => info,
    wait: async (ids) => {
      waitCalls.push(ids);
      return [info];
    },
    list: () => [info],
  };
  const ctx = {
    cwd: process.cwd(),
    session: createSession("ollama", "fake-model", process.cwd()),
    signal: new AbortController().signal,
    subagents: service,
  };

  const byLabel = await waitAgentsTool.execute({ ids: ["Scout"] }, ctx);
  assert.deepEqual(waitCalls[0], ["agent-1"]);
  assert.match(byLabel.content, /Found it/);

  const unknown = await waitAgentsTool.execute({ ids: ["ghost"] }, ctx);
  assert.equal(waitCalls[1], undefined);
  assert.match(unknown.content, /No subagent matched ghost/);
  assert.match(unknown.content, /Found it/);
});

test("subagent tool wrappers format spawn and result output", async () => {
  const info: SubagentInfo = {
    id: "agent-1",
    label: "Scout",
    prompt: "inspect",
    status: "completed",
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    result: "Found the answer.",
  };
  const service: SubagentService = {
    spawn: () => ({ ...info, status: "running", result: undefined }),
    wait: async () => [info],
    list: () => [info],
  };
  const ctx = {
    cwd: process.cwd(),
    session: createSession("ollama", "fake-model", process.cwd()),
    signal: new AbortController().signal,
    subagents: service,
  };

  const spawned = await spawnAgentTool.execute(
    { prompt: "inspect", label: "Scout" },
    ctx,
  );
  assert.match(spawned.content, /Started subagent Scout/);

  const waited = await waitAgentsTool.execute({ ids: ["agent-1"], timeout_ms: 1000 }, ctx);
  assert.match(waited.content, /Found the answer/);
  assert.equal(waited.isError, undefined);
});

test("subagent failures report the stop reason and partial output", async () => {
  const manager = new SubagentManager({
    settings: { ...settings, subagentMaxSteps: 12 },
    cwd: process.cwd(),
    emit: () => {},
    runner: async (session) => {
      session.messages.push({ role: "assistant", content: "I started exploring." });
      return { ok: false, aborted: false, reason: "steps_exhausted", stepsUsed: 12, lastTool: "grep" };
    },
  });
  const info = manager.spawn({ prompt: "audit" });
  const [finished] = await manager.wait([info.id], 5000);
  assert.equal(finished.status, "failed");
  assert.equal(finished.reason, "steps_exhausted");
  assert.equal(finished.stepsUsed, 12);
  assert.equal(finished.lastTool, "grep");
  assert.match(finished.result || "", /I started exploring/);
  assert.match(finished.result || "", /incomplete/);
});
