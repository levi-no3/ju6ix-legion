import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { ToolSchema } from "../llm/types.js";
import type { Session } from "../session/session.js";
import type { AgentToolResult } from "../agent/types.js";
import type { SessionStore } from "../session/store.js";
import type { SubagentService } from "../../types.js";

export interface LegionToolContext {
  session: Session;
  cwd: string;
  signal: AbortSignal;
  allowOutsideRoots?: string[];
  allowEntirePc?: boolean;
  allowLocalFetch?: boolean;
  sessions?: SessionStore;
  subagents?: SubagentService;
}

export interface LegionToolApproval {
  required: boolean;
  force?: boolean;
  destructive?: boolean;
  reason?: string;
  scope?: string;
  scopeLabel?: string;
}

export type LegionApprovalDecision = "once" | "always" | "deny";

export interface LegionApprovalRequest {
  tool: string;
  preview: string;
  details?: string;
  scope: string;
  scopeLabel: string;
  force: boolean;
  destructive: boolean;
  reason?: string;
  allowAlways: boolean;
}

export interface LegionTool extends ToolSchema {
  execute(input: unknown, ctx: LegionToolContext): Promise<AgentToolResult>;
  requiresApproval?: boolean;
  preview?(input: unknown): string;
  approvalDetails?(input: unknown, ctx: LegionToolContext): string;
  approval?(
    input: unknown,
    ctx: LegionToolContext,
  ): LegionToolApproval | Promise<LegionToolApproval>;
}

interface RegisteredTool {
  tool: LegionTool;
  disposed: boolean;
}

export class ToolRegistry extends Service {
  static provide = "tools";

  private readonly tools = new Map<string, RegisteredTool>();

  constructor(ctx: Context) {
    super(ctx);
  }

  register(tools: LegionTool | readonly LegionTool[]): () => void {
    const values = Array.isArray(tools) ? tools : [tools];
    for (const tool of values) {
      if (!tool.name || tool.name.trim() !== tool.name) {
        throw new Error("Tool name must be a non-blank trimmed string.");
      }
      if (this.tools.has(tool.name)) throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    const registered = values.map((tool) => {
      const entry: RegisteredTool = { tool, disposed: false };
      this.tools.set(tool.name, entry);
      return entry;
    });
    this.ctx.emit("tools/updated");
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      for (const entry of registered) {
        entry.disposed = true;
        if (this.tools.get(entry.tool.name) === entry) this.tools.delete(entry.tool.name);
      }
      this.ctx.emit("tools/updated");
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  get(name: string): LegionTool | undefined {
    return this.tools.get(name)?.tool;
  }

  list(): LegionTool[] {
    return [...this.tools.values()].map((entry) => entry.tool);
  }

  schemas(): ToolSchema[] {
    return this.list().map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    }));
  }

  async execute(name: string, input: unknown, ctx: LegionToolContext): Promise<AgentToolResult> {
    const tool = this.tools.get(name)?.tool;
    if (!tool) throw new Error(`Unknown tool "${name}".`);
    return tool.execute(input, ctx);
  }
}
