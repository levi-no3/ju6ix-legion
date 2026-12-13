/**
 * Human-facing `/compact` command.
 *
 * Parsing is deliberately small and model-free: the command takes no
 * arguments, and its outcome is a single human-readable line plus the
 * optional structured compaction result.
 *
 * @module legion/compaction/command
 */

import type { LlmMessage } from "../llm/types.js";
import type { CompactionOptions, CompactionResult } from "./types.js";
import type { CompactionService } from "./service.js";

export type CompactCommand =
  | { kind: "compact" }
  | { kind: "help" }
  | { kind: "error"; text: string };

export interface CompactCommandResult {
  kind: "ok" | "error";
  text: string;
  result?: CompactionResult;
}

export const COMPACT_USAGE = "Usage: /compact (no arguments)";

/** Parse a `/compact` invocation. */
export function parseCompactCommand(input: string): CompactCommand {
  const trimmed = input.trim();
  if (trimmed === "" || trimmed === "/help" || trimmed === "/compact help") {
    return { kind: "help" };
  }
  const parts = trimmed.split(/\s+/);
  if (parts[0] !== "/compact") {
    return { kind: "error", text: `Unknown command.\n${COMPACT_USAGE}` };
  }
  if (parts.length > 1) {
    return { kind: "error", text: `The /compact command takes no arguments.\n${COMPACT_USAGE}` };
  }
  return { kind: "compact" };
}

/** Execute a parsed command against the compaction service. */
export async function runCompactCommand(
  service: Pick<CompactionService, "compact">,
  messages: readonly LlmMessage[],
  options: CompactionOptions = {},
): Promise<CompactCommandResult> {
  try {
    const result = await service.compact(messages, options);
    if (!result.compacted) {
      return {
        kind: "error",
        text: "Nothing to compact: the conversation has no closed turns older than the retained window.",
        result,
      };
    }
    return {
      kind: "ok",
      text: `Compacted ${result.compactedCount} earlier message${result.compactedCount === 1 ? "" : "s"}; `
        + `${result.keptCount} recent message${result.keptCount === 1 ? "" : "s"} kept.`,
      result,
    };
  } catch (error) {
    return {
      kind: "error",
      text: `Compaction failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
