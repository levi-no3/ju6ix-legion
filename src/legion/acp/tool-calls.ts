/**
 * ACP tool-call lifecycle tracking.
 *
 * The tracker keeps a small mutable record per call so a bridge (or an agent
 * adapter) can emit the standard start/update pair without re-deriving state
 * from session events.
 *
 * @module legion/acp/tool-calls
 */

import { randomUuid } from "../kernel/crypto.js";
import type {
  AcpContentBlock,
  AcpSessionUpdate,
  AcpToolCallContent,
  AcpToolCallLocation,
  AcpToolKind,
  AcpToolStatus,
} from "./types.js";

export interface AcpToolCallState {
  toolCallId: string;
  title: string;
  kind: AcpToolKind;
  status: AcpToolStatus;
  rawInput?: unknown;
  rawOutput?: unknown;
  content: AcpToolCallContent[];
  locations: AcpToolCallLocation[];
}

export interface AcpToolStartInput {
  title: string;
  kind?: AcpToolKind;
  status?: AcpToolStatus;
  rawInput?: unknown;
  content?: AcpToolCallContent[];
  locations?: AcpToolCallLocation[];
}

export interface AcpToolUpdateInput {
  title?: string;
  status?: AcpToolStatus;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: AcpToolCallContent[];
  locations?: AcpToolCallLocation[];
}

/** Convenience constructors for tool-call payload content. */
export function toolCallText(text: string): AcpToolCallContent {
  return { type: "content", content: { type: "text", text } };
}

export function toolCallContent(content: AcpContentBlock): AcpToolCallContent {
  return { type: "content", content };
}

/**
 * Track one prompt's tool calls and emit standard updates.
 */
export class AcpToolCallTracker {
  private readonly calls = new Map<string, AcpToolCallState>();
  private readonly emit: (update: AcpSessionUpdate) => void;
  private readonly createId: () => string;

  constructor(emit: (update: AcpSessionUpdate) => void, createId: () => string = randomUuid) {
    this.emit = emit;
    this.createId = createId;
  }

  /** Begin a call; returns its generated id. */
  start(input: AcpToolStartInput): string {
    const toolCallId = this.createId();
    const state: AcpToolCallState = {
      toolCallId,
      title: input.title,
      kind: input.kind ?? "other",
      status: input.status ?? "in_progress",
      content: [...(input.content ?? [])],
      locations: [...(input.locations ?? [])],
      ...(input.rawInput === undefined ? {} : { rawInput: input.rawInput }),
    };
    this.calls.set(toolCallId, state);
    this.emit({
      sessionUpdate: "tool_call",
      toolCallId,
      title: state.title,
      kind: state.kind,
      status: state.status,
      ...(state.content.length === 0 ? {} : { content: [...state.content] }),
      ...(state.locations.length === 0 ? {} : { locations: [...state.locations] }),
      ...(state.rawInput === undefined ? {} : { rawInput: state.rawInput }),
    });
    return toolCallId;
  }

  /** Patch one tracked call and emit the update. */
  update(toolCallId: string, input: AcpToolUpdateInput): boolean {
    const state = this.calls.get(toolCallId);
    if (state === undefined) return false;
    if (input.title !== undefined) state.title = input.title;
    if (input.status !== undefined) state.status = input.status;
    if (input.rawInput !== undefined) state.rawInput = input.rawInput;
    if (input.rawOutput !== undefined) state.rawOutput = input.rawOutput;
    if (input.content !== undefined) state.content = [...state.content, ...input.content];
    if (input.locations !== undefined) state.locations = [...state.locations, ...input.locations];
    this.emit({
      sessionUpdate: "tool_call_update",
      toolCallId,
      title: state.title,
      status: state.status,
      ...(state.content.length === 0 ? {} : { content: [...state.content] }),
      ...(state.locations.length === 0 ? {} : { locations: [...state.locations] }),
      ...(state.rawInput === undefined ? {} : { rawInput: state.rawInput }),
      ...(state.rawOutput === undefined ? {} : { rawOutput: state.rawOutput }),
    });
    return true;
  }

  /** Finish one call with a terminal status. */
  complete(
    toolCallId: string,
    input: { status?: "completed" | "failed"; rawOutput?: unknown; content?: AcpToolCallContent[] } = {},
  ): boolean {
    return this.update(toolCallId, {
      status: input.status ?? "completed",
      ...(input.rawOutput === undefined ? {} : { rawOutput: input.rawOutput }),
      ...(input.content === undefined ? {} : { content: input.content }),
    });
  }

  /** Drop tracking state without emitting; used after a turn settles. */
  clear(): void {
    this.calls.clear();
  }

  get(toolCallId: string): AcpToolCallState | undefined {
    const state = this.calls.get(toolCallId);
    return state === undefined
      ? undefined
      : { ...state, content: [...state.content], locations: [...state.locations] };
  }

  list(): AcpToolCallState[] {
    return [...this.calls.values()].map((state) => ({
      ...state,
      content: [...state.content],
      locations: [...state.locations],
    }));
  }
}
