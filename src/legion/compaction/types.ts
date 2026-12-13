import type { LlmMessage } from "../llm/types.js";

export type Summarizer = (messages: readonly LlmMessage[]) => string | Promise<string>;

export interface CompactionOptions {
  keepRecentTurns?: number;
  maxSummaryChars?: number;
  summarizer?: Summarizer;
  triggerRatio?: number;
}

export interface CompactionResult {
  messages: LlmMessage[];
  summary: string;
  compactedCount: number;
  keptCount: number;
  compacted: boolean;
}

export interface PruneOptions {
  maxToolChars?: number;
  keepRecentToolResults?: number;
}
