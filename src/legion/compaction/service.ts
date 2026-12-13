import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import type { LlmMessage } from "../llm/types.js";
import { estimateMessageTokens, estimateTextTokens } from "../llm/token-meter.js";
import type { CompactionOptions, CompactionResult, PruneOptions, Summarizer } from "./types.js";
import { offloadImages, type ImageOffloadOptions, type ImageOffloadResult } from "./image-offload.js";
import {
  selectCompactableRegion,
  splitRegion,
  type CompactionRegion,
  type RegionSelectionOptions,
} from "./region.js";
import {
  pruneToolResultsByBudget,
  type ToolResultPruneConfig,
} from "./tool-result-pruner.js";

const DEFAULT_KEEP_TURNS = 3;
const DEFAULT_SUMMARY_CHARS = 8_000;
const DEFAULT_PRUNE_CHARS = 2_000;

function messageText(message: LlmMessage): string {
  return message.content
    .map((block) => {
      if (block.type === "text" || block.type === "reasoning") return block.text;
      if (block.type === "tool-call") return `[tool ${block.name} ${block.arguments}]`;
      return "";
    })
    .join("\n")
    .trim();
}

export function extractiveSummary(messages: readonly LlmMessage[], maxChars: number): string {
  const lines: string[] = [];
  for (const message of messages) {
    const text = messageText(message);
    if (!text) continue;
    const clipped = text.length > 500 ? `${text.slice(0, 500)}...` : text;
    lines.push(`${message.role}: ${clipped}`);
  }
  const joined = lines.join("\n");
  if (joined.length <= maxChars) return joined;
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  return `${joined.slice(0, head)}\n... [middle omitted] ...\n${joined.slice(-tail)}`;
}

const defaultSummarizer: Summarizer = (messages) => extractiveSummary(messages, DEFAULT_SUMMARY_CHARS);

export function pruneToolResults(messages: readonly LlmMessage[], options: PruneOptions = {}): LlmMessage[] {
  const maxChars = Math.max(100, options.maxToolChars ?? DEFAULT_PRUNE_CHARS);
  const keepRecent = Math.max(0, options.keepRecentToolResults ?? 2);
  const toolIndices = messages
    .map((message, index) => (message.role === "tool" ? index : -1))
    .filter((index) => index >= 0);
  const protectedIndices = new Set(toolIndices.slice(-keepRecent));
  return messages.map((message, index) => {
    if (message.role !== "tool" || protectedIndices.has(index)) return message;
    const text = messageText(message);
    if (text.length <= maxChars) return message;
    const placeholder = `[older tool result pruned: ${text.length} chars]`;
    return { ...message, content: [{ type: "text" as const, text: placeholder }] };
  });
}

export class CompactionService extends Service {
  static provide = "compaction";

  private readonly keepRecentTurns: number;
  private readonly maxSummaryChars: number;
  private readonly summarizer: Summarizer;
  private readonly triggerRatio: number;

  constructor(ctx: Context, options: CompactionOptions = {}) {
    super(ctx);
    this.keepRecentTurns = Math.max(0, options.keepRecentTurns ?? DEFAULT_KEEP_TURNS);
    this.maxSummaryChars = Math.max(200, options.maxSummaryChars ?? DEFAULT_SUMMARY_CHARS);
    this.summarizer = options.summarizer ?? defaultSummarizer;
    this.triggerRatio = Math.min(1, Math.max(0.1, options.triggerRatio ?? 0.8));
  }

  estimateTokens(messages: readonly LlmMessage[]): number {
    return messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
  }

  shouldCompact(messages: readonly LlmMessage[], contextWindow: number): boolean {
    if (contextWindow <= 0) return false;
    return this.estimateTokens(messages) / contextWindow >= this.triggerRatio;
  }

  async compact(messages: readonly LlmMessage[], options: CompactionOptions = {}): Promise<CompactionResult> {
    const keepTurns = Math.max(0, options.keepRecentTurns ?? this.keepRecentTurns);
    const maxSummaryChars = Math.max(200, options.maxSummaryChars ?? this.maxSummaryChars);
    const summarizer = options.summarizer ?? this.summarizer;
    const userIndices = messages
      .map((message, index) => (message.role === "user" ? index : -1))
      .filter((index) => index >= 0);
    if (userIndices.length <= keepTurns) {
      return { messages: [...messages], summary: "", compactedCount: 0, keptCount: messages.length, compacted: false };
    }
    const cutIndex = userIndices[userIndices.length - keepTurns] ?? userIndices[0];
    const older = messages.slice(0, cutIndex);
    const recent = messages.slice(cutIndex);
    let summary = (await summarizer(older)).trim();
    if (summary.length > maxSummaryChars) summary = summary.slice(0, maxSummaryChars);
    if (!summary) summary = extractiveSummary(older, maxSummaryChars);
    const summaryMessage: LlmMessage = {
      id: `compaction-${randomUuid()}`,
      role: "system",
      content: [{ type: "text", text: `[Compacted history: ${older.length} earlier messages summarized]\n${summary}` }],
    };
    const compactedMessages = [summaryMessage, ...recent];
    this.ctx.emit("compaction/performed", { compactedCount: older.length, keptCount: recent.length });
    return {
      messages: compactedMessages,
      summary,
      compactedCount: older.length,
      keptCount: recent.length,
      compacted: true,
    };
  }

  async compactRegion(
    messages: readonly LlmMessage[],
    region: CompactionRegion,
    options: CompactionOptions = {},
  ): Promise<CompactionResult> {
    const maxSummaryChars = Math.max(200, options.maxSummaryChars ?? this.maxSummaryChars);
    const summarizer = options.summarizer ?? this.summarizer;
    const split = splitRegion(messages, region);
    let summary = (await summarizer(split.region)).trim();
    if (summary.length > maxSummaryChars) summary = summary.slice(0, maxSummaryChars);
    if (!summary) summary = extractiveSummary(split.region, maxSummaryChars);
    const summaryMessage: LlmMessage = {
      id: `compaction-${randomUuid()}`,
      role: "system",
      content: [{
        type: "text",
        text: `[Compacted history: ${split.region.length} earlier message${split.region.length === 1 ? "" : "s"} summarized]\n${summary}`,
      }],
    };
    const compactedMessages = [...split.before, summaryMessage, ...split.after];
    this.ctx.emit("compaction/performed", {
      compactedCount: split.region.length,
      keptCount: split.before.length + split.after.length,
      start: region.start,
      end: region.end,
    });
    return {
      messages: compactedMessages,
      summary,
      compactedCount: split.region.length,
      keptCount: split.before.length + split.after.length,
      compacted: true,
    };
  }

  /** Pick and compact the oldest safe region in one step. */
  async compactOldestRegion(
    messages: readonly LlmMessage[],
    options: RegionSelectionOptions & CompactionOptions = {},
  ): Promise<CompactionResult | null> {
    const region = selectCompactableRegion(messages, options);
    if (region === null) return null;
    return this.compactRegion(messages, region, options);
  }

  /** Choose a region without mutating anything. */
  selectRegion(messages: readonly LlmMessage[], options: RegionSelectionOptions = {}): CompactionRegion | null {
    return selectCompactableRegion(messages, options);
  }

  /** Apply the deterministic head/tail tool-result budget. */
  pruneToolMessages(
    messages: readonly LlmMessage[],
    config: ToolResultPruneConfig = {},
  ): LlmMessage[] {
    return pruneToolResultsByBudget(messages, config);
  }

  /** Replace the oldest images with stable text placeholders. */
  offloadOldImages(
    messages: readonly LlmMessage[],
    options: ImageOffloadOptions = {},
  ): ImageOffloadResult {
    return offloadImages(messages, options);
  }

  async compactIfNeeded(
    messages: readonly LlmMessage[],
    contextWindow: number,
    options: CompactionOptions = {},
  ): Promise<CompactionResult> {
    if (!this.shouldCompact(messages, contextWindow)) {
      return { messages: [...messages], summary: "", compactedCount: 0, keptCount: messages.length, compacted: false };
    }
    return this.compact(messages, options);
  }

  pressure(messages: readonly LlmMessage[], contextWindow: number): { tokens: number; ratio: number } {
    const tokens = this.estimateTokens(messages);
    return { tokens, ratio: contextWindow > 0 ? tokens / contextWindow : 0 };
  }

  systemTokens(text: string): number {
    return estimateTextTokens(text);
  }
}
