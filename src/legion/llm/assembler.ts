import type {
  ContentBlock,
  FinishReason,
  LlmFailure,
  LlmMessage,
  ModelMessageSource,
  StreamChunk,
  TokenUsage,
  ToolCallBlock,
} from "./types.js";
import { createAssistantMessage } from "./messages.js";

export class BlockAssembler {
  private text = "";
  private reasoning = "";
  private readonly toolCalls: ToolCallBlock[] = [];
  private _usage: TokenUsage | undefined;
  private _finish: FinishReason | undefined;
  private _failure: LlmFailure | undefined;

  get usage(): TokenUsage | undefined {
    return this._usage;
  }

  get finish(): FinishReason | undefined {
    return this._finish;
  }

  get failure(): LlmFailure | undefined {
    return this._failure;
  }

  push(chunk: StreamChunk): void {
    switch (chunk.type) {
      case "text-delta":
        this.text += chunk.text;
        return;
      case "reasoning-delta":
        this.reasoning += chunk.text;
        return;
      case "tool-call":
        this.toolCalls.push({
          type: "tool-call",
          id: chunk.id,
          name: chunk.name,
          arguments: chunk.arguments,
        });
        return;
      case "usage":
        this._usage = { ...chunk.usage };
        return;
      case "finish":
        this._finish = chunk.reason;
        return;
      case "error":
        this._failure = { ...chunk.failure };
        this._finish = "error";
        return;
    }
  }

  blocks(): ContentBlock[] {
    const blocks: ContentBlock[] = [];
    if (this.reasoning) blocks.push({ type: "reasoning", text: this.reasoning });
    if (this.text) blocks.push({ type: "text", text: this.text });
    blocks.push(...this.toolCalls);
    return blocks;
  }

  message(source?: ModelMessageSource): LlmMessage {
    return createAssistantMessage(this.blocks(), source);
  }

  reset(): void {
    this.text = "";
    this.reasoning = "";
    this.toolCalls.length = 0;
    this._usage = undefined;
    this._finish = undefined;
    this._failure = undefined;
  }
}
