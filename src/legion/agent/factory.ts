import type { Context } from "../kernel/context.js";
import { asAgentId, type SessionId } from "../kernel/brand.js";
import type { LlmRuntime } from "../llm/runtime.js";
import type { SessionStore } from "../session/store.js";
import { LegionAgent } from "./agent.js";
import type { PromptComposer } from "../prompt/composer.js";
import type { ContextBuilder } from "../context/builder.js";
import type {
  AgentFactory,
  AgentHandle,
  AgentOptions,
  AgentToolExecutor,
  CreateAgentOptions,
  ResumeAgentOptions,
} from "./types.js";

export interface CoreAgentFactoryOptions {
  sessions: SessionStore;
  llm: LlmRuntime;
  defaults: AgentOptions;
  executor?: AgentToolExecutor;
  prompt?: PromptComposer;
  contextBuilder?: ContextBuilder;
}

export class CoreAgentFactory implements AgentFactory {
  constructor(private readonly options: CoreAgentFactoryOptions) {}

  async createAgent(_ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> {
    const session = await this.options.sessions.create({
      ...(options.sessionId === undefined ? {} : { id: options.sessionId }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.title === undefined ? {} : { title: options.title }),
    });
    return this.attach(session.id, options.agentOptions);
  }

  async resume(_ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle> {
    const session = await this.options.sessions.load(options.sessionId);
    return this.attach(options.sessionId, options.agentOptions);
  }

  private attach(sessionId: SessionId, overrides: AgentOptions | undefined): AgentHandle {
    const session = this.options.sessions.get(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" is not live.`);
    const agent = new LegionAgent({
      id: asAgentId(sessionId),
      session,
      sessions: this.options.sessions,
      llm: this.options.llm,
      options: { ...this.options.defaults, ...overrides },
      executor: this.options.executor,
      ...(this.options.prompt === undefined ? {} : { prompt: this.options.prompt }),
      ...(this.options.contextBuilder === undefined
        ? {}
        : { contextBuilder: this.options.contextBuilder }),
    });
    return {
      agent,
      dispose: async () => {
        await agent.dispose();
        await this.options.sessions.delete(sessionId);
      },
    };
  }
}
