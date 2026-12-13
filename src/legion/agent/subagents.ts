import { asAgentId, asSessionId } from "../kernel/brand.js";
import { randomUuid } from "../kernel/crypto.js";
import type { LlmRuntime } from "../llm/runtime.js";
import { messageText, type ToolSchema } from "../llm/index.js";
import type { SessionStore } from "../session/store.js";
import type { SubagentInfo, SubagentService } from "../../types.js";
import { LegionAgent } from "./agent.js";
import type { AgentOptions, AgentToolExecutor } from "./types.js";

export interface LegionSubagentOptions {
  sessions: SessionStore;
  llm: LlmRuntime;
  agentOptions: AgentOptions;
  cwd?: string;
  tools?: ToolSchema[];
  system?: string;
  executor?: AgentToolExecutor;
  maxActive?: number;
  maxRetained?: number;
}

interface ManagedSubagent {
  info: SubagentInfo;
  done: Promise<void>;
  controller: AbortController;
  agent?: LegionAgent;
}

function cleanLabel(value: string | undefined, fallback: string): string {
  const label = (value ?? "").replace(/\s+/g, " ").trim();
  return (label || fallback).slice(0, 48);
}

function completedInfo(info: SubagentInfo, result: Awaited<ReturnType<LegionAgent["run"]>>): void {
  info.finishedAt = new Date().toISOString();
  info.stepsUsed = result.stepsUsed;
  info.reason = result.reason === "completed" ? undefined : result.reason;
  if (result.ok) {
    info.status = "completed";
    info.result = result.message ? messageText(result.message) : "";
  } else if (result.reason === "aborted") {
    info.status = "aborted";
    info.error = "Subagent was aborted.";
  } else {
    info.status = "failed";
    info.error = `Subagent stopped: ${result.reason}.`;
    info.result = result.message ? messageText(result.message) : undefined;
  }
}

export class LegionSubagentService implements SubagentService {
  private readonly managed = new Map<string, ManagedSubagent>();
  private sequence = 0;

  constructor(private readonly options: LegionSubagentOptions) {}

  activeCount(): number {
    let count = 0;
    for (const managed of this.managed.values()) {
      if (managed.info.status === "running") count++;
    }
    return count;
  }

  spawn(input: { prompt: string; label?: string }): SubagentInfo {
    const maxActive = Math.max(1, this.options.maxActive ?? 8);
    if (this.activeCount() >= maxActive) {
      throw new Error(`At most ${maxActive} subagents can run at once.`);
    }
    const id = randomUuid();
    const info: SubagentInfo = {
      id,
      label: cleanLabel(input.label, `Subagent ${++this.sequence}`),
      prompt: input.prompt,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    const controller = new AbortController();
    const managed: ManagedSubagent = { info, controller, done: Promise.resolve() };
    managed.done = (async () => {
      try {
        const session = await this.options.sessions.create({
          id: asSessionId(id),
          cwd: this.options.cwd ?? process.cwd(),
          title: info.label,
        });
        const agent = new LegionAgent({
          id: asAgentId(id),
          session,
          sessions: this.options.sessions,
          llm: this.options.llm,
          options: {
            ...this.options.agentOptions,
            ...(this.options.tools === undefined ? {} : { tools: this.options.tools }),
            ...(this.options.system === undefined ? {} : { system: this.options.system }),
          },
          executor: this.options.executor,
        });
        managed.agent = agent;
        const result = await agent.run(input.prompt, controller.signal);
        completedInfo(info, result);
      } catch (error) {
        info.status = "failed";
        info.error = error instanceof Error ? error.message : String(error);
        info.finishedAt = new Date().toISOString();
      } finally {
        this.trim();
      }
    })();
    this.managed.set(id, managed);
    return { ...info };
  }

  list(): SubagentInfo[] {
    return [...this.managed.values()].map((managed) => ({ ...managed.info }));
  }

  async wait(ids?: string[], timeoutMs = 300_000, signal?: AbortSignal): Promise<SubagentInfo[]> {
    const selected = ids && ids.length > 0
      ? ids.map((id) => this.managed.get(id)).filter((value): value is ManagedSubagent => Boolean(value))
      : [...this.managed.values()];
    if (selected.length === 0) return [];
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
    });
    let onAbort: (() => void) | undefined;
    const aborted = signal
      ? new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          onAbort = () => resolve();
          signal.addEventListener("abort", onAbort, { once: true });
        })
      : undefined;
    try {
      await Promise.race([
        Promise.all(selected.map((managed) => managed.done)),
        timeout,
        ...(aborted ? [aborted] : []),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
    return selected.map((managed) => ({ ...managed.info }));
  }

  private trim(): void {
    const retained = Math.max(1, this.options.maxRetained ?? 20);
    const finished = [...this.managed.entries()]
      .filter(([, managed]) => managed.info.status !== "running")
      .sort((left, right) => left[1].info.startedAt.localeCompare(right[1].info.startedAt));
    while (this.managed.size > retained && finished.length > 0) {
      const entry = finished.shift();
      if (entry) this.managed.delete(entry[0]);
    }
  }
}
