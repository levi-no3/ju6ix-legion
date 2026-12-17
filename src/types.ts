export type ProviderName = "ollama" | "gpt2" | "openai" | "openrouter" | "sandbase" | "anthropic";

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ImageAttachment {
  mimeType: string;
  data: string;
  name?: string;
}

export type Message =
  | { role: "user"; content: string; images?: ImageAttachment[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | {
      role: "tool";
      toolCallId: string;
      name: string;
      content: string;
      isError?: boolean;
      truncated?: { originalChars: number; spillPath: string };
    };

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

export interface SessionData {
  id: string;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  provider: ProviderName;
  model: string;
  messages: Message[];
  todos: TodoItem[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  summary?: string;
  display?: string;
}

export type SubagentStatus = "running" | "completed" | "failed" | "aborted";

export type AgentStopReason =
  | "steps_exhausted"
  | "token_exhausted"
  | "provider_error"
  | "no_final_answer"
  | "aborted";

export interface SubagentInfo {
  id: string;
  label: string;
  prompt: string;
  status: SubagentStatus;
  startedAt: string;
  finishedAt?: string;
  result?: string;
  error?: string;
  reason?: AgentStopReason;
  stepsUsed?: number;
  lastTool?: string;
}

export interface SubagentService {
  spawn(input: { prompt: string; label?: string }): SubagentInfo;
  wait(ids: string[] | undefined, timeoutMs: number, signal?: AbortSignal): Promise<SubagentInfo[]>;
  list(): SubagentInfo[];
}

export interface ToolContext {
  cwd: string;
  session: SessionData;
  signal: AbortSignal;
  allowOutsideRoots?: string[];
  allowEntirePc?: boolean;
  allowLocalFetch?: boolean;
  subagents?: SubagentService;
}

export interface ToolApproval {
  required: boolean;
  force?: boolean;
  destructive?: boolean;
  reason?: string;
  scope?: string;
  scopeLabel?: string;
}

export interface Tool extends ToolSchema {
  requiresApproval?: boolean;
  preview?: (input: unknown) => string;
  approvalDetails?: (input: unknown) => string;
  approval?: (input: unknown, ctx: ToolContext) => ToolApproval | Promise<ToolApproval>;
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSchema[];
  temperature: number;
  maxTokens: number;
  contextWindow: number;
  effort?: "low" | "medium" | "high" | "max";
  signal?: AbortSignal;
}

export interface StreamHandlers {
  onText(text: string): void;
  onReasoning?(text: string): void;
  onNotice?(message: string): void;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface ProviderResult {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  finishReason?: string;
}

export interface Provider {
  readonly name: ProviderName;
  stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult>;
}

export type ApprovalDecision = "once" | "always" | "deny";

export interface ApprovalRequest {
  tool: string;
  preview: string;
  details?: string;
  scope?: string;
  scopeLabel?: string;
  force?: boolean;
  destructive?: boolean;
  reason?: string;
  allowAlways?: boolean;
}

export interface Ui {
  text(chunk: string): void;
  reasoning(chunk: string): void;
  endAssistant(): void;
  thinking(label: string): void;
  stopThinking(): void;
  toolStart(name: string, preview: string): void;
  toolResult(name: string, result: ToolResult, durationMs: number): void;
  notice(message: string): void;
  error(message: string): void;
  approve(request: ApprovalRequest): Promise<ApprovalDecision>;
}
