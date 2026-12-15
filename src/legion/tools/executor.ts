import type { AgentToolExecutor } from "../agent/types.js";
import type { ToolCallBlock } from "../llm/types.js";
import type { SessionStore } from "../session/store.js";
import type { SubagentService } from "../../types.js";
import type {
  LegionApprovalDecision,
  LegionApprovalRequest,
  LegionToolApproval,
  LegionToolContext,
  ToolRegistry,
} from "./registry.js";

export interface RegistryExecutorOptions {
  cwd?: string;
  allowOutsideRoots?: string[];
  allowEntirePc?: boolean;
  allowLocalFetch?: boolean;
  sessions?: SessionStore;
  subagents?: SubagentService;
  mode?: "ask" | "yolo";
  allowDestructive?: boolean;
  approvedTools?: Set<string>;
  approve?: (
    request: LegionApprovalRequest,
  ) => LegionApprovalDecision | Promise<LegionApprovalDecision>;
}

function denied(content: string): { content: string; isError: true } {
  return { content, isError: true };
}

export function createRegistryExecutor(
  registry: ToolRegistry,
  options: RegistryExecutorOptions = {},
): AgentToolExecutor {
  const granted = options.approvedTools ?? new Set<string>();
  const mode = options.mode ?? "ask";

  return async (call: ToolCallBlock, context) => {
    let input: unknown;
    try {
      input = JSON.parse(call.arguments);
    } catch (error) {
      return denied(
        `Invalid JSON arguments for ${call.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const tool = registry.get(call.name);
    if (!tool) return denied(`Unknown tool "${call.name}".`);

    const toolCtx: LegionToolContext = {
      session: context.session,
      cwd: options.cwd ?? context.session.header.cwd ?? process.cwd(),
      signal: context.signal,
      allowOutsideRoots: options.allowOutsideRoots,
      allowEntirePc: options.allowEntirePc,
      allowLocalFetch: options.allowLocalFetch,
      sessions: options.sessions,
      subagents: options.subagents,
    };
    let assessment: LegionToolApproval = {
      required: Boolean(tool.requiresApproval),
      scope: tool.name,
      scopeLabel: tool.name,
    };
    if (tool.approval) {
      try {
        assessment = await tool.approval(input, toolCtx);
      } catch (error) {
        assessment = {
          required: true,
          force: true,
          reason: `Approval check failed: ${error instanceof Error ? error.message : String(error)}`,
          scope: tool.name,
          scopeLabel: tool.name,
        };
      }
    }

    const destructive = Boolean(assessment.destructive);
    const destructiveGuard = destructive && !options.allowDestructive;
    const bypassYolo = Boolean(assessment.force) && !(destructive && options.allowDestructive);
    const scope = assessment.scope ?? tool.name;
    const approvalKey = `${tool.name}:${scope}`;
    const alreadyGranted = granted.has(approvalKey);
    const needsPrompt =
      assessment.required &&
      (destructiveGuard || !alreadyGranted) &&
      (destructiveGuard || bypassYolo || mode !== "yolo");

    if (needsPrompt) {
      if (!options.approve) {
        return denied(`Approval is required for ${tool.name}, but no approval handler is available.`);
      }
      const preview = tool.preview?.(input) ?? tool.name;
      let decision: LegionApprovalDecision;
      try {
        decision = await options.approve({
          tool: tool.name,
          preview,
          details: tool.approvalDetails?.(input, toolCtx) ?? preview,
          scope: approvalKey,
          scopeLabel: assessment.scopeLabel ?? scope,
          force: bypassYolo,
          destructive,
          reason: assessment.reason,
          allowAlways: !destructiveGuard,
        });
      } catch {
        decision = "deny";
      }
      if (decision === "always" && !destructiveGuard) granted.add(approvalKey);
      if (decision === "deny") {
        return denied(
          `The user denied permission to use ${tool.name}${assessment.reason ? ` (${assessment.reason})` : ""}.`,
        );
      }
    }

    try {
      return await registry.execute(call.name, input, toolCtx);
    } catch (error) {
      return denied(error instanceof Error ? error.message : String(error));
    }
  };
}
