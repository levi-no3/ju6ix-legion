/**
 * Deterministic tool-result pruning with an explicit middle marker.
 *
 * Large tool output contributes most of a coding conversation's context. The
 * pruner keeps a head and a tail of each oversized result and replaces the
 * middle with one stable marker, independent of any model call.
 *
 * @module legion/compaction/tool-result-pruner
 */

import type { LlmMessage } from "../llm/types.js";

export const PRUNE_MARKER = "\n\n[... tool result middle pruned ...]\n\n";

export interface ToolResultPruneConfig {
  /** Results at or below this code-point length are untouched. */
  thresholdChars?: number;
  /** Code points retained from the start. */
  headChars?: number;
  /** Code points retained from the end. */
  tailChars?: number;
}

export interface ResolvedToolResultPruneConfig {
  thresholdChars: number;
  headChars: number;
  tailChars: number;
}

const DEFAULT_CONFIG: ResolvedToolResultPruneConfig = {
  thresholdChars: 8192,
  headChars: 4096,
  tailChars: 1024,
};

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

/** Validate and detach a pruning budget. */
export function resolvePruneConfig(
  config: ToolResultPruneConfig = {},
): ResolvedToolResultPruneConfig {
  const resolved: ResolvedToolResultPruneConfig = {
    thresholdChars: config.thresholdChars ?? DEFAULT_CONFIG.thresholdChars,
    headChars: config.headChars ?? DEFAULT_CONFIG.headChars,
    tailChars: config.tailChars ?? DEFAULT_CONFIG.tailChars,
  };
  for (const [name, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`ToolResultPruneConfig.${name} must be a non-negative safe integer.`);
    }
  }
  if (resolved.thresholdChars === 0) {
    throw new TypeError("ToolResultPruneConfig.thresholdChars must be positive.");
  }
  const emitted = resolved.headChars + codePointLength(PRUNE_MARKER) + resolved.tailChars;
  if (emitted > resolved.thresholdChars) {
    throw new TypeError(
      `ToolResultPruneConfig: headChars + marker + tailChars (${emitted}) must be at most thresholdChars (${resolved.thresholdChars}).`,
    );
  }
  return resolved;
}

/** Prune one text value, preserving surrogate pairs. */
export function pruneToolResultText(
  text: string,
  config: ToolResultPruneConfig = {},
): string {
  const resolved = resolvePruneConfig(config);
  const points = Array.from(text);
  if (points.length <= resolved.thresholdChars) return text;
  const head = points.slice(0, resolved.headChars).join("");
  const tail = resolved.tailChars === 0
    ? ""
    : points.slice(points.length - resolved.tailChars).join("");
  return `${head}${PRUNE_MARKER}${tail}`;
}

/** Prune every oversized tool message; other roles pass through unchanged. */
export function pruneToolResultsByBudget(
  messages: readonly LlmMessage[],
  config: ToolResultPruneConfig = {},
): LlmMessage[] {
  const resolved = resolvePruneConfig(config);
  return messages.map((message) => {
    if (message.role !== "tool") return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== "text" || codePointLength(block.text) <= resolved.thresholdChars) {
        return block;
      }
      changed = true;
      return { ...block, text: pruneToolResultText(block.text, resolved) };
    });
    return changed ? { ...message, content } : message;
  });
}
