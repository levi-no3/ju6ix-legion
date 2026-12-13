import type { ApprovalDecision, ApprovalRequest, ToolResult, Ui } from "./types.js";

export type WebBlock =
  | { type: "text"; text: string }
  | {
      type: "tool";
      id: string;
      name: string;
      preview: string;
      status: "running" | "ok" | "error";
      summary?: string;
      display?: string;
    }
  | {
      type: "approval";
      requestId: string;
      tool: string;
      preview: string;
      details?: string;
      scopeLabel?: string;
      destructive?: boolean;
      reason?: string;
      decision?: ApprovalDecision;
    };

interface PendingApproval {
  resolve: (decision: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
  tool: string;
  preview: string;
  details?: string;
  scopeLabel?: string;
  destructive?: boolean;
  reason?: string;
}

export interface WebApprovalSnapshot {
  requestId: string;
  tool: string;
  preview: string;
  details?: string;
  scopeLabel?: string;
  destructive?: boolean;
  reason?: string;
}

export interface WebSnapshot {
  blocks: WebBlock[];
  reasoning: string;
  approvals: WebApprovalSnapshot[];
}

export type WebEventEmitter = (event: Record<string, unknown> & { type: string }) => void;

export class WebUi implements Ui {
  private readonly blocks: WebBlock[] = [];
  private reasoningText = "";
  private readonly pending = new Map<string, PendingApproval>();
  private toolSequence = 0;
  private approvalSequence = 0;
  private lastToolId: string | undefined;
  private readonly emit: WebEventEmitter;
  private readonly sessionId: string;

  constructor(sessionId: string, emit: WebEventEmitter) {
    this.sessionId = sessionId;
    this.emit = emit;
  }

  private send(type: string, data: Record<string, unknown> = {}): void {
    this.emit({ type, sessionId: this.sessionId, ...data });
  }

  text(chunk: string): void {
    if (!chunk) return;
    const last = this.blocks[this.blocks.length - 1];
    if (last?.type === "text") last.text += chunk;
    else this.blocks.push({ type: "text", text: chunk });
    this.send("text_delta", { text: chunk });
  }

  reasoning(chunk: string): void {
    if (!chunk) return;
    this.reasoningText += chunk;
    this.send("reasoning_delta", { text: chunk });
  }

  endAssistant(): void {
    this.send("assistant_end");
  }

  thinking(label: string): void {
    this.send("thinking", { active: true, label });
  }

  stopThinking(): void {
    this.send("thinking", { active: false });
  }

  toolStart(name: string, preview: string): void {
    const id = `tool-${++this.toolSequence}`;
    this.lastToolId = id;
    this.blocks.push({ type: "tool", id, name, preview, status: "running" });
    this.send("tool_start", { toolId: id, name, preview });
  }

  toolResult(name: string, result: ToolResult, durationMs: number): void {
    const id = this.lastToolId ?? `tool-${this.toolSequence}`;
    for (let index = this.blocks.length - 1; index >= 0; index--) {
      const block = this.blocks[index];
      if (block.type === "tool" && block.id === id) {
        block.status = result.isError ? "error" : "ok";
        block.summary = result.summary;
        block.display = result.display ?? (!result.isError ? undefined : result.content);
        break;
      }
    }
    this.send("tool_result", {
      toolId: id,
      name,
      summary: result.summary,
      isError: Boolean(result.isError),
      display: result.display,
      content: result.isError ? result.content : undefined,
      durationMs,
    });
  }

  notice(message: string): void {
    this.send("notice", { message });
  }

  error(message: string): void {
    this.send("error", { message });
  }

  approve(request: ApprovalRequest): Promise<ApprovalDecision> {
    const requestId = `${this.sessionId}:approval-${++this.approvalSequence}`;
    return new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(requestId)) return;
        this.pending.delete(requestId);
        this.finishApprovalBlock(requestId, "deny");
        this.send("approval_resolved", { requestId, decision: "deny" });
        resolve("deny");
      }, 5 * 60_000);
      timer.unref?.();
      this.pending.set(requestId, {
        resolve,
        timer,
        tool: request.tool,
        preview: request.preview,
        details: request.details,
        scopeLabel: request.scopeLabel,
        destructive: request.destructive,
        reason: request.reason,
      });
      this.blocks.push({
        type: "approval",
        requestId,
        tool: request.tool,
        preview: request.preview,
        details: request.details,
        scopeLabel: request.scopeLabel,
        destructive: request.destructive,
        reason: request.reason,
      });
      this.send("approval_request", {
        requestId,
        tool: request.tool,
        preview: request.preview,
        details: request.details,
        scopeLabel: request.scopeLabel,
        destructive: request.destructive,
        reason: request.reason,
        allowAlways: request.allowAlways,
      });
    });
  }

  private finishApprovalBlock(requestId: string, decision: ApprovalDecision): void {
    for (let index = this.blocks.length - 1; index >= 0; index--) {
      const block = this.blocks[index];
      if (block.type === "approval" && block.requestId === requestId) {
        block.decision = decision;
        break;
      }
    }
  }

  resolveApproval(requestId: string, decision: ApprovalDecision): boolean {
    const pending = this.pending.get(requestId);
    if (!pending) return false;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    this.finishApprovalBlock(requestId, decision);
    this.send("approval_resolved", { requestId, decision });
    pending.resolve(decision);
    return true;
  }

  abortPending(): void {
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [requestId, pending] of entries) {
      clearTimeout(pending.timer);
      this.finishApprovalBlock(requestId, "deny");
      this.send("approval_resolved", { requestId, decision: "deny" });
      pending.resolve("deny");
    }
  }

  snapshot(): WebSnapshot {
    return {
      blocks: this.blocks.map((block) => ({ ...block })),
      reasoning: this.reasoningText,
      approvals: [...this.pending.entries()].map(([requestId, pending]) => ({
        requestId,
        tool: pending.tool,
        preview: pending.preview,
        details: pending.details,
        scopeLabel: pending.scopeLabel,
        destructive: pending.destructive,
        reason: pending.reason,
      })),
    };
  }
}
