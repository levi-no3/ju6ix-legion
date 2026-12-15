import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runTurn, type AgentRuntime } from "../src/agent.js";
import type { Settings } from "../src/config.js";
import { createSession } from "../src/sessions.js";
import { buildSystemPrompt } from "../src/prompt.js";
import { readFileTool } from "../src/tools/fs.js";
import type {
  ApprovalDecision,
  ApprovalRequest,
  ChatRequest,
  Message,
  Provider,
  ProviderResult,
  StreamHandlers,
  ToolResult,
  Ui,
} from "../src/types.js";

class FakeUi implements Ui {
  texts: string[] = [];
  notices: string[] = [];
  errors: string[] = [];
  toolStarts: string[] = [];
  results: ToolResult[] = [];
  approveCalls: ApprovalRequest[] = [];
  decisions: ApprovalDecision[] = ["once"];

  text(chunk: string): void {
    this.texts.push(chunk);
  }
  reasoning(): void {}
  endAssistant(): void {}
  thinking(): void {}
  stopThinking(): void {}
  toolStart(name: string, preview: string): void {
    this.toolStarts.push(`${name} ${preview}`);
  }
  toolResult(_name: string, result: ToolResult): void {
    this.results.push(result);
  }
  notice(message: string): void {
    this.notices.push(message);
  }
  error(message: string): void {
    this.errors.push(message);
  }
  async approve(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.approveCalls.push(request);
    return this.decisions.shift() ?? "deny";
  }
}

class ScriptedProvider implements Provider {
  readonly name = "ollama" as const;
  requests: ChatRequest[] = [];
  private index = 0;

  constructor(
    private readonly script: Array<ProviderResult | ((messages: Message[]) => ProviderResult)>,
  ) {}

  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    this.requests.push(request);
    const step = this.script[Math.min(this.index, this.script.length - 1)];
    this.index++;
    const result = typeof step === "function" ? step(request.messages) : step;
    if (result.content) handlers.onText(result.content);
    return result;
  }
}

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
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
    ...overrides,
  };
}

async function setup(t: any): Promise<{ cwd: string; runtime: (provider: Provider, ui: FakeUi) => AgentRuntime }> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "harness-agent-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  return {
    cwd,
    runtime: (provider, ui) => ({
      settings: settings(),
      provider,
      ui,
      cwd,
      signal: new AbortController().signal,
      approvedTools: new Set<string>(),
      saveSession: async () => {},
    }),
  };
}

test("agent executes a tool and returns a final answer", async (t) => {
  const { cwd, runtime } = await setup(t);
  await fs.writeFile(path.join(cwd, "a.txt"), "hello\n", "utf8");
  const provider = new ScriptedProvider([
    {
      content: "Checking files.",
      toolCalls: [{ id: "call_1", name: "list_dir", arguments: '{"path":"."}' }],
    },
    (messages) => ({
      content: messages.some((message) => message.role === "tool" && message.content.includes("a.txt"))
        ? "done"
        : "missing result",
      toolCalls: [],
    }),
  ]);
  const ui = new FakeUi();
  const session = createSession("ollama", "fake-model", cwd);

  const result = await runTurn(session, "list files", runtime(provider, ui));

  assert.equal(result.ok, true);
  assert.equal(provider.requests.length, 2);
  assert.equal(ui.toolStarts.length, 1);
  assert.match(ui.toolStarts[0], /list_dir/);
  assert.equal(ui.results.length, 1);
  assert.match(ui.results[0].content, /a\.txt/);
  assert.equal(ui.errors.length, 0);
  assert.deepEqual(
    session.messages.map((message) => message.role),
    ["user", "assistant", "tool", "assistant"],
  );
  assert.equal(session.messages[3].role, "assistant");
  assert.equal(session.messages[3].content, "done");
});

test("denied tools are not executed and the model sees the denial", async (t) => {
  const { cwd, runtime } = await setup(t);
  const command =
    process.platform === "win32"
      ? "Set-Content -LiteralPath marker.txt -Value ran"
      : "printf ran > marker.txt";
  const provider = new ScriptedProvider([
    {
      content: "",
      toolCalls: [{ id: "call_1", name: "shell", arguments: JSON.stringify({ command }) }],
    },
    () => ({ content: "cannot write", toolCalls: [] }),
  ]);
  const ui = new FakeUi();
  ui.decisions = ["deny"];
  const session = createSession("ollama", "fake-model", cwd);

  const result = await runTurn(session, "write marker", runtime(provider, ui));

  assert.equal(result.ok, true);
  assert.equal(ui.approveCalls.length, 1);
  assert.equal(ui.approveCalls[0].tool, "shell");
  assert.equal(ui.results[0].isError, true);
  assert.match(ui.results[0].content, /denied/);
  await assert.rejects(() => fs.access(path.join(cwd, "marker.txt")));
  const toolMessage = provider.requests[1].messages.find((message) => message.role === "tool");
  assert.ok(toolMessage);
  assert.match(toolMessage.content, /denied/);
});

test("always approval is scoped to the executable, not the whole shell tool", async (t) => {
  const { cwd, runtime } = await setup(t);
  const provider = new ScriptedProvider([
    {
      content: "",
      toolCalls: [{ id: "call_git", name: "shell", arguments: JSON.stringify({ command: "git status" }) }],
    },
    {
      content: "",
      toolCalls: [
        {
          id: "call_delete",
          name: "shell",
          arguments: JSON.stringify({ command: "Remove-Item -Recurse -Force C:\\Users" }),
        },
      ],
    },
    { content: "done", toolCalls: [] },
  ]);
  const ui = new FakeUi();
  ui.decisions = ["always", "deny"];
  const session = createSession("ollama", "fake-model", cwd);

  const result = await runTurn(session, "run commands", runtime(provider, ui));

  assert.equal(result.ok, true);
  assert.equal(ui.approveCalls.length, 2);
  assert.match(ui.approveCalls[0].scopeLabel || "", /git/);
  assert.equal(ui.approveCalls[0].allowAlways, true);
  assert.equal(ui.approveCalls[1].destructive, true);
  assert.equal(ui.approveCalls[1].allowAlways, false);
  assert.match(ui.approveCalls[1].reason || "", /Destructive/);
});

test("yolo skips prompts for non-destructive shell commands", async (t) => {
  const { cwd, runtime } = await setup(t);
  const provider = new ScriptedProvider([
    {
      content: "",
      toolCalls: [{ id: "call_echo", name: "shell", arguments: JSON.stringify({ command: "echo ok" }) }],
    },
    { content: "done", toolCalls: [] },
  ]);
  const ui = new FakeUi();
  const session = createSession("ollama", "fake-model", cwd);

  await runTurn(session, "echo", {
    ...runtime(provider, ui),
    settings: settings({ approval: { mode: "yolo", allow: [], allowDestructive: false } }),
  });

  assert.equal(ui.approveCalls.length, 0);
  assert.equal(ui.results.length, 1);
});

test("allowDestructive opts out of the forced guard in yolo", async (t) => {
  const { cwd, runtime } = await setup(t);
  const provider = new ScriptedProvider([
    {
      content: "",
      toolCalls: [
        {
          id: "call_delete",
          name: "shell",
          arguments: JSON.stringify({ command: "rm -rf ./ju6ix-missing-dir-do-not-create" }),
        },
      ],
    },
    { content: "done", toolCalls: [] },
  ]);
  const ui = new FakeUi();
  const session = createSession("ollama", "fake-model", cwd);

  await runTurn(session, "delete missing dir", {
    ...runtime(provider, ui),
    settings: settings({
      approval: { mode: "yolo", allow: [], allowDestructive: true },
    }),
  });

  assert.equal(ui.approveCalls.length, 0);
});

test("yolo still forces approval for destructive shell commands", async (t) => {
  const { cwd, runtime } = await setup(t);
  const provider = new ScriptedProvider([
    {
      content: "",
      toolCalls: [
        {
          id: "call_delete",
          name: "shell",
          arguments: JSON.stringify({ command: "Remove-Item -Recurse -Force C:\\Users" }),
        },
      ],
    },
    { content: "stopped", toolCalls: [] },
  ]);
  const ui = new FakeUi();
  ui.decisions = ["deny"];
  const session = createSession("ollama", "fake-model", cwd);

  await runTurn(session, "try delete", {
    ...runtime(provider, ui),
    settings: settings({ approval: { mode: "yolo", allow: [], allowDestructive: false } }),
  });

  assert.equal(ui.approveCalls.length, 1);
  assert.equal(ui.approveCalls[0].destructive, true);
});

test("independent read tools run in parallel and keep message order", async (t) => {
  const { cwd, runtime } = await setup(t);
  const original = readFileTool.execute;
  const paths = ["one.txt", "two.txt", "three.txt", "four.txt"];
  readFileTool.execute = async (input) => {
    const file = String((input as { path?: string }).path ?? "");
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { content: `read ${file}`, summary: "ok" };
  };
  try {
    const provider = new ScriptedProvider([
      {
        content: "",
        toolCalls: paths.map((path, index) => ({
          id: `read_${index}`,
          name: "read_file",
          arguments: JSON.stringify({ path }),
        })),
      },
      { content: "done", toolCalls: [] },
    ]);
    const ui = new FakeUi();
    const session = createSession("ollama", "fake-model", cwd);
    const started = Date.now();
    await runTurn(session, "read files", runtime(provider, ui));
    const elapsed = Date.now() - started;

    assert.ok(elapsed < 400, `parallel reads took ${elapsed}ms`);
    const toolMessages = session.messages.filter((message) => message.role === "tool");
    assert.deepEqual(
      toolMessages.map((message) => message.role === "tool" && message.toolCallId),
      ["read_0", "read_1", "read_2", "read_3"],
    );
  } finally {
    readFileTool.execute = original;
  }
});

test("a throwing approval hook fails closed", async (t) => {
  const { cwd, runtime } = await setup(t);
  const original = readFileTool.approval;
  readFileTool.approval = () => {
    throw new Error("hook exploded");
  };
  try {
    const provider = new ScriptedProvider([
      {
        content: "",
        toolCalls: [{ id: "read_1", name: "read_file", arguments: JSON.stringify({ path: "notes.txt" }) }],
      },
      { content: "done", toolCalls: [] },
    ]);
    const ui = new FakeUi();
    ui.decisions = ["deny"];
    const session = createSession("ollama", "fake-model", cwd);

    await runTurn(session, "read notes", runtime(provider, ui));

    assert.equal(ui.approveCalls.length, 1);
    assert.equal(ui.approveCalls[0].force, true);
    assert.match(ui.approveCalls[0].reason || "", /Approval check failed/);
  } finally {
    readFileTool.approval = original;
  }
});

test("a cached protected-path grant is reused", async (t) => {
  const { cwd, runtime } = await setup(t);
  await fs.writeFile(path.join(cwd, ".env"), "SECRET=1\n", "utf8");
  const provider = new ScriptedProvider([
    {
      content: "",
      toolCalls: [{ id: "read_1", name: "read_file", arguments: JSON.stringify({ path: ".env" }) }],
    },
    {
      content: "",
      toolCalls: [{ id: "read_2", name: "read_file", arguments: JSON.stringify({ path: ".env" }) }],
    },
    { content: "done", toolCalls: [] },
  ]);
  const ui = new FakeUi();
  ui.decisions = ["always"];
  const session = createSession("ollama", "fake-model", cwd);

  await runTurn(session, "read secret", runtime(provider, ui));

  assert.equal(ui.approveCalls.length, 1);
  assert.equal(ui.approveCalls[0].allowAlways, true);
  assert.equal(ui.results.length, 2);
});

test("partial streamed text is retained when the provider fails", async (t) => {
  const { cwd, runtime } = await setup(t);
  const provider: Provider = {
    name: "ollama",
    async stream(_request, handlers): Promise<ProviderResult> {
      handlers.onText("partial answer");
      throw new Error("network down");
    },
  };
  const ui = new FakeUi();
  const session = createSession("ollama", "fake-model", cwd);

  const result = await runTurn(session, "answer", runtime(provider, ui));

  assert.equal(result.ok, false);
  assert.equal(session.messages.at(-1)?.role, "assistant");
  assert.equal(session.messages.at(-1)?.content, "partial answer");
  assert.ok(ui.errors.some((message) => message.includes("network down")));
});

test("an interrupt aborts the turn", async (t) => {
  const { cwd } = await setup(t);
  const provider: Provider = {
    name: "ollama",
    async stream(request): Promise<ProviderResult> {
      return new Promise((_resolve, reject) => {
        const abort = (): void => reject(new Error("aborted"));
        if (request.signal?.aborted) abort();
        else request.signal?.addEventListener("abort", abort, { once: true });
      });
    },
  };
  const ui = new FakeUi();
  const controller = new AbortController();
  const session = createSession("ollama", "fake-model", cwd);
  const runtime: AgentRuntime = {
    settings: settings(),
    provider,
    ui,
    cwd,
    signal: controller.signal,
    approvedTools: new Set<string>(),
    saveSession: async () => {},
  };

  const timer = setTimeout(() => controller.abort(), 30);
  const result = await runTurn(session, "do something", runtime);
  clearTimeout(timer);

  assert.equal(result.aborted, true);
  assert.equal(result.ok, false);
  assert.ok(ui.notices.some((message) => message.includes("Interrupted")));
});

test("system prompt discloses the active approval mode", () => {
  const ask = buildSystemPrompt({ cwd: process.cwd(), settings: settings() });
  assert.match(ask, /require user approval/);
  assert.doesNotMatch(ask, /No human approval/);
  const yolo = buildSystemPrompt({
    cwd: process.cwd(),
    settings: settings({ approval: { mode: "yolo", allow: [], allowDestructive: false } }),
  });
  assert.match(yolo, /Approval mode: yolo/);
  assert.match(yolo, /No human approval/);
  assert.doesNotMatch(yolo, /require user approval/);
});
