import type { Context } from "../kernel/context.js";
import type { AgentId } from "../kernel/brand.js";
import type { LlmMessage, ToolSchema, ToolCallBlock } from "../llm/types.js";
import type { Session } from "../session/session.js";
import type { SessionId } from "../kernel/brand.js";

export type AgentStatus = "idle" | "running" | "disposed";

export interface AgentOptions {
  provider: string;
  model: string;
  system?: string;
  tools?: ToolSchema[];
  temperature?: number;
  maxTokens?: number;
  maxSteps?: number;
  approvalMode?: "ask" | "yolo";
  allowDestructive?: boolean;
  subagents?: boolean;
}

export interface AgentToolResult {
  content: string;
  isError?: boolean;
}

export type AgentToolExecutor = (
  call: ToolCallBlock,
  context: { session: Session; signal: AbortSignal },
) => Promise<AgentToolResult>;

export type AgentRunReason =
  | "completed"
  | "steps_exhausted"
  | "token_exhausted"
  | "no_final_answer"
  | "aborted";

export interface AgentRunResult {
  ok: boolean;
  reason: AgentRunReason;
  stepsUsed: number;
  message?: LlmMessage;
}

export interface AgentInput {
  kind: "user" | "system";
  text: string;
}

export interface CreateAgentOptions {
  sessionId?: SessionId;
  cwd?: string;
  title?: string;
  agentOptions?: AgentOptions;
  signal?: AbortSignal;
}

export interface ResumeAgentOptions {
  sessionId: SessionId;
  agentOptions?: AgentOptions;
  signal?: AbortSignal;
}

export interface AgentHandle {
  agent: import("./agent.js").LegionAgent;
  dispose(): Promise<void>;
}

export interface AgentFactory {
  createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle>;
  resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle>;
}

export interface AgentInfo {
  id: AgentId;
  session: Session;
  status: AgentStatus;
}
