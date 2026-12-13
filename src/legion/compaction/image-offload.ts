/**
 * Deterministic image offload.
 *
 * Legion's model messages are text-first, but imported and legacy histories
 * may carry image blocks. When a provider asks the harness to omit images, the
 * oldest occurrences (outside the protected recent window) are replaced with a
 * stable text placeholder. Assistant images are model output and are never
 * offloaded.
 *
 * @module legion/compaction/image-offload
 */

import type { ContentBlock, LlmMessage } from "../llm/types.js";

/** Structural image block accepted by the offloader. */
export interface OffloadableImageBlock {
  type: "image";
  /** Present when an earlier pass already replaced the payload. */
  offloaded?: boolean;
  mediaType?: string;
  mimeType?: string;
  attachmentId?: string;
  [key: string]: unknown;
}

type OffloadBlock = ContentBlock | OffloadableImageBlock;

export interface ImageOffloadOptions {
  /** Trailing image occurrences left untouched; defaults to 2. */
  keepRecent?: number;
  /** Message roles eligible for offload; defaults to `user` and `tool`. */
  roles?: readonly string[];
}

export interface ImageOffloadResult {
  messages: LlmMessage[];
  offloaded: number;
}

/** Count every image occurrence, including already-offloaded ones. */
export function countImageBlocks(messages: readonly LlmMessage[]): number {
  let count = 0;
  for (const message of messages) {
    for (const block of message.content as readonly OffloadBlock[]) {
      if (block.type === "image") count += 1;
    }
  }
  return count;
}

/**
 * Replace the oldest eligible images with a text placeholder.
 * Input order is preserved; the returned messages are new objects only where
 * content changed.
 */
export function offloadImages(
  messages: readonly LlmMessage[],
  options: ImageOffloadOptions = {},
): ImageOffloadResult {
  const keepRecent = Math.max(0, options.keepRecent ?? 2);
  const roles = new Set(options.roles ?? ["user", "tool"]);
  const occurrences: Array<{ message: number; block: number }> = [];
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!roles.has(message.role)) continue;
    const blocks = message.content as readonly OffloadBlock[];
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      if (blocks[blockIndex].type === "image") occurrences.push({ message: messageIndex, block: blockIndex });
    }
  }
  const selected = occurrences.slice(0, Math.max(0, occurrences.length - keepRecent));
  if (selected.length === 0) return { messages: [...messages], offloaded: 0 };

  const byMessage = new Map<number, Set<number>>();
  for (const occurrence of selected) {
    const set = byMessage.get(occurrence.message) ?? new Set<number>();
    set.add(occurrence.block);
    byMessage.set(occurrence.message, set);
  }

  const output = messages.map((message, messageIndex) => {
    const indexes = byMessage.get(messageIndex);
    if (indexes === undefined) return message;
    const content = (message.content as readonly OffloadBlock[]).map((block, blockIndex) => {
      if (!indexes.has(blockIndex) || block.type !== "image") return block;
      const label = block.mediaType ?? block.mimeType ?? "image";
      return {
        type: "text" as const,
        text: `[image offloaded: ${label}]`,
      };
    });
    return { ...message, content: content as ContentBlock[] };
  });
  return { messages: output, offloaded: selected.length };
}
