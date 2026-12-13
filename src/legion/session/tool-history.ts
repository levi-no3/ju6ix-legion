import type { ToolCallBlock } from "../llm/types.js";
import type { ProjectionDefinition } from "./projection.js";
import { deriveEventMessage } from "./surface.js";

export interface ToolHistoryEntry {
  callId: string;
  name: string;
  arguments: string;
  status: "pending" | "completed" | "error";
  content?: string;
}

export interface ToolHistoryState {
  entries: ToolHistoryEntry[];
  lastTool?: string;
}

export const toolHistoryProjection: ProjectionDefinition<ToolHistoryState> = {
  key: "toolHistory",
  init: () => ({ entries: [] }),
  apply: (state, event) => {
    const message = deriveEventMessage(event);
    if (!message) return state;
    if (message.role === "assistant") {
      const calls = message.content.filter(
        (block): block is ToolCallBlock => block.type === "tool-call",
      );
      if (calls.length === 0) return state;
      return {
        entries: [
          ...state.entries,
          ...calls.map((call) => ({
            callId: call.id,
            name: call.name,
            arguments: call.arguments,
            status: "pending" as const,
          })),
        ],
        lastTool: calls[calls.length - 1]?.name ?? state.lastTool,
      };
    }
    if (message.role !== "tool" || !message.toolCallId) return state;
    const existing = state.entries.find((entry) => entry.callId === message.toolCallId);
    if (!existing) return state;
    return {
      entries: state.entries.map((entry) =>
        entry.callId === message.toolCallId
          ? {
              ...entry,
              status: message.isError ? "error" : "completed",
              content: message.content
                .filter((block) => block.type === "text")
                .map((block) => block.text)
                .join(""),
            }
          : entry,
      ),
      lastTool: existing.name,
    };
  },
};
