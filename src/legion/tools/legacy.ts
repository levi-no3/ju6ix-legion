import type { Tool as LegacyTool, ToolContext as LegacyToolContext } from "../../types.js";
import { legacySessionFromSession } from "../session/legacy.js";
import type { AgentToolResult } from "../agent/types.js";
import type { LegionTool, LegionToolContext, LegionToolApproval, ToolRegistry } from "./registry.js";

export interface LegacyToolAdapterOptions {
  cwd?: string;
  provider?: "ollama" | "gpt2" | "openai" | "openrouter" | "sandbase" | "anthropic";
  model?: string;
  allowOutsideRoots?: string[];
  allowEntirePc?: boolean;
  allowLocalFetch?: boolean;
}

const DEFAULT_TOOL_NAMES = new Set([
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "glob",
  "grep",
  "shell",
  "webfetch",
  "spawn_agent",
  "wait_agents",
]);

export class LegacyToolAdapter implements LegionTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly requiresApproval: boolean | undefined;

  constructor(
    private readonly tool: LegacyTool,
    private readonly options: LegacyToolAdapterOptions = {},
  ) {
    this.name = tool.name;
    this.description = tool.description;
    this.parameters = tool.parameters;
    this.requiresApproval = tool.requiresApproval;
  }

  preview(input: unknown): string {
    return this.tool.preview?.(input) ?? this.tool.name;
  }

  private legacyContext(ctx: LegionToolContext): LegacyToolContext {
    const session = legacySessionFromSession(ctx.session, {
      cwd: ctx.cwd,
      provider: this.options.provider,
      model: this.options.model,
    });
    session.cwd = ctx.cwd;
    return {
      cwd: ctx.cwd,
      session,
      signal: ctx.signal,
      allowOutsideRoots: ctx.allowOutsideRoots ?? this.options.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc ?? this.options.allowEntirePc,
      allowLocalFetch: ctx.allowLocalFetch ?? this.options.allowLocalFetch,
      subagents: ctx.subagents,
    };
  }

  approvalDetails(input: unknown, ctx: LegionToolContext): string {
    return this.tool.approvalDetails?.(input) ?? this.preview(input);
  }

  async approval(input: unknown, ctx: LegionToolContext): Promise<LegionToolApproval> {
    if (this.tool.approval) {
      try {
        return await this.tool.approval(input, this.legacyContext(ctx));
      } catch (error) {
        return {
          required: true,
          force: true,
          reason: `Approval check failed: ${error instanceof Error ? error.message : String(error)}`,
          scope: this.name,
          scopeLabel: this.name,
        };
      }
    }
    return {
      required: Boolean(this.requiresApproval),
      scope: this.name,
      scopeLabel: this.name,
    };
  }

  async execute(input: unknown, ctx: LegionToolContext): Promise<AgentToolResult> {
    try {
      const result = await this.tool.execute(input, this.legacyContext(ctx));
      return {
        content: result.content,
        ...(result.isError === undefined ? {} : { isError: result.isError }),
      };
    } catch (error) {
      return {
        content: error instanceof Error ? error.message : String(error),
        isError: true,
      };
    }
  }
}

export function registerLegacyTools(
  registry: ToolRegistry,
  tools: readonly LegacyTool[],
  options: LegacyToolAdapterOptions = {},
): () => void {
  return registry.register(
    tools
      .filter((tool) => DEFAULT_TOOL_NAMES.has(tool.name))
      .map((tool) => new LegacyToolAdapter(tool, options)),
  );
}
