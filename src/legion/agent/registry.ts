import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { AgentId } from "../kernel/brand.js";
import type {
  AgentFactory,
  AgentHandle,
  AgentInfo,
  CreateAgentOptions,
  ResumeAgentOptions,
} from "./types.js";

export class AgentRegistry extends Service {
  static provide = "agents";

  private factory: AgentFactory | undefined;
  private readonly agents = new Map<AgentId, AgentHandle>();

  constructor(ctx: Context) {
    super(ctx);
  }

  setFactory(factory: AgentFactory | undefined): void {
    this.factory = factory;
  }

  async create(options: CreateAgentOptions): Promise<AgentHandle> {
    const factory = this.requireFactory();
    const handle = await factory.createAgent(this.ctx, options);
    if (this.agents.has(handle.agent.id)) {
      await handle.dispose();
      throw new Error(`Agent "${handle.agent.id}" is already registered.`);
    }
    return this.own(handle);
  }

  async resume(options: ResumeAgentOptions): Promise<AgentHandle> {
    const factory = this.requireFactory();
    const handle = await factory.resume(this.ctx, options);
    if (this.agents.has(handle.agent.id)) {
      await handle.dispose();
      throw new Error(`Agent "${handle.agent.id}" is already registered.`);
    }
    return this.own(handle);
  }

  get(id: AgentId): AgentHandle | undefined {
    return this.agents.get(id);
  }

  list(): AgentInfo[] {
    return [...this.agents.values()].map((handle) => handle.agent.info());
  }

  private requireFactory(): AgentFactory {
    if (!this.factory) throw new Error("No agent factory is registered.");
    return this.factory;
  }

  private own(handle: AgentHandle): AgentHandle {
    let disposed = false;
    const owned: AgentHandle = {
      agent: handle.agent,
      dispose: async () => {
        if (disposed) return;
        disposed = true;
        await handle.dispose();
        this.agents.delete(handle.agent.id);
        this.ctx.emit("agent/disposed", handle.agent);
      },
    };
    this.agents.set(handle.agent.id, owned);
    this.ctx.emit("agent/created", handle.agent);
    return owned;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.agents.values()].map((handle) => handle.dispose()));
    this.factory = undefined;
  }
}
