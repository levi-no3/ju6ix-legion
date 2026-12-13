/**
 * Safe compaction-region selection.
 *
 * A region is an inclusive index range over the model-visible message list.
 * Selection preserves the most recent user turns and never cuts an assistant
 * tool-call away from the tool results that follow it.
 *
 * @module legion/compaction/region
 */

import type { LlmMessage } from "../llm/types.js";

export interface CompactionRegion {
  /** Inclusive first message index. */
  start: number;
  /** Inclusive last message index. */
  end: number;
}

export interface RegionSelectionOptions {
  /** Trailing user turns retained unsummarized; defaults to 3. */
  keepRecentTurns?: number;
  /** Minimum messages a useful region must contain; defaults to 1. */
  minMessages?: number;
}

const DEFAULT_KEEP_TURNS = 3;

function hasToolCall(message: LlmMessage): boolean {
  return message.content.some((block) => block.type === "tool-call");
}

/** Move the region end left until it no longer cuts a tool-call/result pair. */
export function adjustRegionForToolPairs(
  messages: readonly LlmMessage[],
  region: CompactionRegion,
): CompactionRegion | null {
  let end = Math.min(region.end, messages.length - 1);
  while (end >= region.start && hasToolCall(messages[end])) {
    end -= 1;
  }
  if (end < region.start) return null;
  return { start: region.start, end };
}

/**
 * Choose the oldest contiguous region that can be summarized while keeping
 * recent user turns and tool-result pairs whole.
 */
export function selectCompactableRegion(
  messages: readonly LlmMessage[],
  options: RegionSelectionOptions = {},
): CompactionRegion | null {
  if (messages.length === 0) return null;
  const keepTurns = Math.max(0, options.keepRecentTurns ?? DEFAULT_KEEP_TURNS);
  const minimum = Math.max(1, options.minMessages ?? 1);
  const userIndices = messages
    .map((message, index) => (message.role === "user" ? index : -1))
    .filter((index) => index >= 0);

  let cutIndex: number;
  if (keepTurns === 0) {
    cutIndex = messages.length;
  } else {
    if (userIndices.length <= keepTurns) return null;
    cutIndex = userIndices[userIndices.length - keepTurns];
  }
  if (cutIndex <= 0) return null;

  const adjusted = adjustRegionForToolPairs(messages, { start: 0, end: cutIndex - 1 });
  if (adjusted === null) return null;
  if (adjusted.end - adjusted.start + 1 < minimum) return null;
  return adjusted;
}

/** Slice the selected region and the retained remainder. */
export function splitRegion(
  messages: readonly LlmMessage[],
  region: CompactionRegion,
): { region: LlmMessage[]; before: LlmMessage[]; after: LlmMessage[] } {
  if (
    !Number.isSafeInteger(region.start) ||
    !Number.isSafeInteger(region.end) ||
    region.start < 0 ||
    region.end < region.start ||
    region.end >= messages.length
  ) {
    throw new RangeError(`Compaction region ${region.start}..${region.end} is outside the message list.`);
  }
  return {
    before: messages.slice(0, region.start),
    region: messages.slice(region.start, region.end + 1),
    after: messages.slice(region.end + 1),
  };
}
