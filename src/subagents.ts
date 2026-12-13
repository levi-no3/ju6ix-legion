import { randomUUID } from "node:crypto";
import { runTurn, type AgentRuntime, type TurnResult } from "./agent.js";
import type { Settings } from "./config.js";
import { buildSubagentPrompt } from "./prompt.js";
import { createProvider } from "./providers/index.js";
import { createSession } from "./sessions.js";
import type {
  ApprovalDecision,
  SessionData,
  SubagentInfo,
  SubagentService,
  ToolResult,
  Ui,
} from "./types.js";

const DEFAULT_MAX_ACTIVE = 8;
const DEFAULT_SUBAGENT_MAX_STEPS = 24;
const MAX_RETAINED = 20;
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "read_file",
  "list_dir",
  "glob",
  "grep",
  "webfetch",
]);

export type SubagentRunner = (
  session: SessionData,
  prompt: string,
  runtime: AgentRuntime,
) => Promise<TurnResult>;

class SilentUi implements Ui {
  lastError = "";

  text(_chunk: string): void {}
  reasoning(_chunk: string): void {}
  endAssistant(): void {}
  thinking(_label: string): void {}
  stopThinking(): void {}
  toolStart(_name: string, _preview: string): void {}
  toolResult(_name: string, _result: ToolResult, _durationMs: number): void {}
  notice(_message: string): void {}
  error(message: string): void {
    this.lastError = message;
  }
  approve(): Promise<ApprovalDecision> {
    return Promise.resolve("deny");
  }
}

interface ManagedAgent {
  info: SubagentInfo;
  controller: AbortController;
  promise: Promise<void>;
  resolve: () => void;
}

function lastAssistantText(session: SessionData): string {
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index];
    if (message.role === "assistant" && message.content.trim()) {
      return message.content.trim();
    }
  }
  return "";
}

function cleanLabel(value: string | undefined, fallback: string): string {
  const label = (value ?? "").replace(/\s+/g, " ").trim();
  return (label || fallback).slice(0, 48);
}

function incompleteMarker(reason: string, stepsUsed?: number, lastTool?: string): string {
  const details = [
    `reason: ${reason}`,
    stepsUsed === undefined ? "" : `steps: ${stepsUsed}`,
    lastTool ? `last tool: ${lastTool}` : "",
  ].filter(Boolean);
  return `[incomplete: ${details.join("; ")}]`;
}

export class SubagentManager implements SubagentService {
  private settings: Settings;
  private cwd: string;
  private readonly emit: (agents: SubagentInfo[]) => void;
  private readonly runner: SubagentRunner;
  private readonly agents = new Map<string, ManagedAgent>();
  private sequence = 0;

  constructor(options: {
    settings: Settings;
    cwd: string;
    emit: (agents: SubagentInfo[]) => void;
    runner?: SubagentRunner;
  }) {
    this.settings = options.settings;
    this.cwd = options.cwd;
    this.emit = options.emit;
    this.runner = options.runner ?? runTurn;
  }

  updateContext(settings: Settings, cwd: string): void {
    this.settings = settings;
    this.cwd = cwd;
  }

  activeCount(): number {
    let count = 0;
    for (const agent of this.agents.values()) {
      if (agent.info.status === "running") count++;
    }
    return count;
  }

  spawn(input: { prompt: string; label?: string }): SubagentInfo {
    const maxActive = Math.max(1, Math.trunc(this.settings.maxSubagents || DEFAULT_MAX_ACTIVE));
    if (this.activeCount() >= maxActive) {
      throw new Error(`At most ${maxActive} subagents can run at once. Wait for one to finish first.`);
    }
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("A subagent task is required.");

    const id = randomUUID().slice(0, 8);
    const label = cleanLabel(input.label, `Agent ${++this.sequence}`);
    const info: SubagentInfo = {
      id,
      label,
      prompt,
      status: "running",
      startedAt: new Date().toISOString(),
    };

    let resolveDone: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const controller = new AbortController();
    const ui = new SilentUi();
    const record: ManagedAgent = {
      info,
      controller,
      promise,
      resolve: resolveDone,
    };
    this.agents.set(id, record);
    this.emitList();

    const settings: Settings = {
      ...this.settings,
      maxSteps: Math.max(
        1,
        Math.min(100, Math.trunc(this.settings.subagentMaxSteps || DEFAULT_SUBAGENT_MAX_STEPS)),
      ),
    };
    const session = createSession(settings.provider, settings.model, this.cwd);
    session.title = `Subagent: ${label}`;

    let provider;
    try {
      provider = createProvider(settings);
    } catch (error) {
      info.status = "failed";
      info.reason = "provider_error";
      info.stepsUsed = 0;
      info.error = error instanceof Error ? error.message : String(error);
      info.finishedAt = new Date().toISOString();
      resolveDone();
      this.emitList();
      return { ...info };
    }

    const runtime: AgentRuntime = {
      settings,
      provider,
      ui,
      cwd: this.cwd,
      signal: controller.signal,
      approvedTools: new Set<string>(settings.approval.allow),
      saveSession: async () => {},
      allowedTools: READ_ONLY_TOOLS,
      systemPrompt: buildSubagentPrompt(this.cwd, settings.effort),
    };

    void this.runner(session, prompt, runtime)
      .then((result) => {
        const answer = lastAssistantText(session);
        info.stepsUsed = result.stepsUsed;
        info.lastTool = result.lastTool;
        if (result.aborted) {
          const reason = result.reason ?? "aborted";
          info.status = "aborted";
          info.reason = reason;
          info.error = "Subagent was stopped.";
          info.result = answer
            ? `${answer}\n\n${incompleteMarker(reason, result.stepsUsed, result.lastTool)}`
            : incompleteMarker(reason, result.stepsUsed, result.lastTool);
        } else if (!result.ok) {
          const reason = result.reason ?? "provider_error";
          info.status = "failed";
          info.reason = reason;
          info.error = ui.lastError || result.error || `Subagent failed: ${reason}.`;
          info.result = answer
            ? `${answer}\n\n${incompleteMarker(reason, result.stepsUsed, result.lastTool)}`
            : incompleteMarker(reason, result.stepsUsed, result.lastTool);
        } else if (answer) {
          info.status = "completed";
          info.result = answer;
        } else {
          info.status = "failed";
          info.reason = "no_final_answer";
          info.error = "Subagent finished without a final answer.";
          info.result = incompleteMarker("no_final_answer", result.stepsUsed, result.lastTool);
        }
      })
      .catch((error: unknown) => {
        info.status = "failed";
        info.reason = "provider_error";
        info.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        info.finishedAt = new Date().toISOString();
        resolveDone();
        this.prune();
        this.emitList();
      });

    return { ...info };
  }

  async wait(
    ids: string[] | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<SubagentInfo[]> {
    const selected = ids?.length
      ? [...this.agents.values()].filter((agent) => ids.includes(agent.info.id))
      : [...this.agents.values()];
    if (selected.length === 0) return [];
    if (signal?.aborted) return selected.map((agent) => ({ ...agent.info }));

    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
      timer.unref?.();
    });
    const aborted = new Promise<void>((resolve) => {
      if (!signal) return;
      onAbort = () => resolve();
      signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
      await Promise.race([
        Promise.all(selected.map((agent) => agent.promise)),
        timeout,
        ...(signal ? [aborted] : []),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
    return selected.map((agent) => ({ ...agent.info }));
  }

  list(): SubagentInfo[] {
    const agents = [...this.agents.values()].map((agent) => ({ ...agent.info }));
    agents.sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (a.status !== "running" && b.status === "running") return 1;
      return b.startedAt.localeCompare(a.startedAt);
    });
    return agents;
  }

  abortAll(): void {
    for (const agent of this.agents.values()) {
      if (agent.info.status === "running") agent.controller.abort();
    }
  }

  private prune(): void {
    if (this.agents.size <= MAX_RETAINED) return;
    const finished = [...this.agents.values()]
      .filter((agent) => agent.info.status !== "running")
      .sort((a, b) => a.info.startedAt.localeCompare(b.info.startedAt));
    while (this.agents.size > MAX_RETAINED && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) this.agents.delete(oldest.info.id);
    }
  }

  private emitList(): void {
    this.emit(this.list());
  }
}
