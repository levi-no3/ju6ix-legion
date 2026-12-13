/**
 * Public feedback vocabulary: session-level categories and per-message
 * compare-and-set values.
 *
 * Both kinds of feedback are log-only: they never enter model history.
 *
 * @module legion/feedback/types
 */

import type { Branded, SessionId } from "../kernel/brand.js";
import type { LlmMessageId } from "../llm/types.js";

/** One of the fixed feedback categories; the ids are durable log vocabulary. */
export type FeedbackCategory =
  | "task-result"
  | "instruction-following"
  | "product-interaction"
  | "service-stability"
  | "resource-cost"
  | "security-privacy-permission"
  | "other";

/** Every category in the order product surfaces present them. */
export const FEEDBACK_CATEGORIES = [
  "task-result",
  "instruction-following",
  "product-interaction",
  "service-stability",
  "resource-cost",
  "security-privacy-permission",
  "other",
] as const satisfies readonly FeedbackCategory[];

/** One recorded human remark about a session. */
export interface FeedbackRecord {
  /** Free-text remark with surrounding whitespace removed; never empty when present. */
  text?: string;
  category?: FeedbackCategory;
}

/** Opaque compare-and-set token for one exact feedback item revision. */
export type MessageFeedbackVersion = Branded<string, "MessageFeedbackVersion">;

/** The human's overall judgment of one assistant message. */
export type MessageFeedbackRating = "positive" | "negative";

/** One current feedback value and its opaque mutation token. */
export interface MessageFeedbackItem {
  /** Stable identity of the assistant message inside the owning session. */
  messageId: LlmMessageId;
  rating: MessageFeedbackRating;
  /** Optional explanation, preserved verbatim after validation. */
  note?: string;
  category?: FeedbackCategory;
  /** Equality-only token replaced by every material create or update. */
  version: MessageFeedbackVersion;
  /** Host-assigned creation time in Unix epoch milliseconds. */
  createdAt: number;
  /** Host-assigned time of the most recent material update. */
  updatedAt: number;
}

/** Create or replace feedback for one assistant message. */
export interface MessageFeedbackPutRequest {
  messageId: LlmMessageId;
  rating: MessageFeedbackRating;
  note?: string;
  category?: FeedbackCategory;
  /** Observed item version, or `null` to require that no item exists. */
  ifVersion: MessageFeedbackVersion | null;
}

/** Delete feedback for one message after observing its current version. */
export interface MessageFeedbackDeleteRequest {
  messageId: LlmMessageId;
  /** Observed item version; ignored when the item is already absent. */
  ifVersion: MessageFeedbackVersion;
}

/** A supplied note contains no non-whitespace character. */
export interface MessageFeedbackNoteBlank {
  code: "note-blank";
}

/** A supplied note exceeds the configured UTF-8 byte limit. */
export interface MessageFeedbackNoteTooLarge {
  code: "note-too-large";
  maxBytes: number;
  actualBytes: number;
}

/** The id does not name an append-origin assistant message. */
export interface MessageFeedbackTargetNotFound {
  code: "target-not-found";
  sessionId: SessionId;
  messageId: LlmMessageId;
}

/** A material mutation did not match the addressed item's current version. */
export interface MessageFeedbackVersionConflict {
  code: "version-conflict";
  current: MessageFeedbackItem | null;
}

export type MessageFeedbackFailure =
  | MessageFeedbackNoteBlank
  | MessageFeedbackNoteTooLarge
  | MessageFeedbackTargetNotFound
  | MessageFeedbackVersionConflict;

export interface MessageFeedbackSuccess<T> {
  ok: true;
  value: T;
}

export interface MessageFeedbackRejected<E extends MessageFeedbackFailure> {
  ok: false;
  error: E;
}

export type MessageFeedbackListResult = MessageFeedbackSuccess<{
  items: readonly MessageFeedbackItem[];
}>;

export type MessageFeedbackPutResult =
  | MessageFeedbackSuccess<MessageFeedbackItem>
  | MessageFeedbackRejected<
      | MessageFeedbackNoteBlank
      | MessageFeedbackNoteTooLarge
      | MessageFeedbackTargetNotFound
      | MessageFeedbackVersionConflict
    >;

export type MessageFeedbackDeleteResult =
  | MessageFeedbackSuccess<{ absent: true }>
  | MessageFeedbackRejected<MessageFeedbackVersionConflict>;

/** Payload of the log-only `feedback/message-put` event. */
export interface MessageFeedbackPut {
  sessionId: SessionId;
  item: MessageFeedbackItem;
}

/** Payload of the log-only `feedback/message-delete` event. */
export interface MessageFeedbackDelete {
  sessionId: SessionId;
  messageId: LlmMessageId;
}
