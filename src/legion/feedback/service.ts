import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import { deriveEventMessage } from "../session/surface.js";
import type { Session } from "../session/session.js";
import type { SessionEvent } from "../session/types.js";
import {
  FEEDBACK_CATEGORIES,
  type FeedbackCategory,
  type FeedbackRecord,
  type MessageFeedbackDeleteRequest,
  type MessageFeedbackDeleteResult,
  type MessageFeedbackItem,
  type MessageFeedbackListResult,
  type MessageFeedbackNoteBlank,
  type MessageFeedbackNoteTooLarge,
  type MessageFeedbackPutRequest,
  type MessageFeedbackPutResult,
  type MessageFeedbackVersion,
  type MessageFeedbackVersionConflict,
} from "./types.js";

const DEFAULT_MAX_NOTE_BYTES = 4096;

/** One operation result with a literal discriminant. */
type Success<T> = { ok: true; value: T };
type Rejected<E> = { ok: false; error: E };

function success<T>(value: T): Success<T> {
  return { ok: true, value };
}

function rejected<E>(error: E): Rejected<E> {
  return { ok: false, error };
}

/** Return a caller-owned snapshot detached from the log. */
function snapshotItem(item: MessageFeedbackItem): MessageFeedbackItem {
  return { ...item };
}

function isCategory(value: unknown): value is FeedbackCategory {
  return typeof value === "string" && (FEEDBACK_CATEGORIES as readonly string[]).includes(value);
}

function isItem(value: unknown): value is MessageFeedbackItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Partial<MessageFeedbackItem>;
  return (
    typeof item.messageId === "string" &&
    (item.rating === "positive" || item.rating === "negative") &&
    (item.note === undefined || typeof item.note === "string") &&
    (item.category === undefined || isCategory(item.category)) &&
    typeof item.version === "string" &&
    typeof item.createdAt === "number" &&
    typeof item.updatedAt === "number"
  );
}

function isPutPayload(value: unknown): value is { sessionId: string; item: MessageFeedbackItem } {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as { sessionId?: unknown }).sessionId === "string" &&
      isItem((value as { item?: unknown }).item),
  );
}

function isDeletePayload(value: unknown): value is { sessionId: string; messageId: string } {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as { sessionId?: unknown }).sessionId === "string" &&
      typeof (value as { messageId?: unknown }).messageId === "string",
  );
}

/**
 * Fold current per-message feedback from one session log.
 * Malformed feedback events are rejected rather than silently ignored.
 */
export function currentMessageFeedback(session: Session): MessageFeedbackItem[] {
  const items = new Map<string, MessageFeedbackItem>();
  for (const event of session.log.all()) {
    if (event.type === "feedback/message-put") {
      if (!isPutPayload(event.data)) {
        throw new TypeError("feedback/message-put carries an invalid payload");
      }
      if (event.data.sessionId === session.id) {
        items.set(event.data.item.messageId, event.data.item);
      }
    } else if (event.type === "feedback/message-delete") {
      if (!isDeletePayload(event.data)) {
        throw new TypeError("feedback/message-delete carries an invalid payload");
      }
      if (event.data.sessionId === session.id) {
        items.delete(event.data.messageId);
      }
    }
  }
  return [...items.values()].map(snapshotItem);
}

/** Fold session-level feedback remarks from one session log. */
export function listSessionFeedback(session: Session): FeedbackRecord[] {
  const records: FeedbackRecord[] = [];
  for (const event of session.log.all()) {
    if (event.type !== "feedback/record") continue;
    const data = event.data as Partial<FeedbackRecord> | undefined;
    if (!data || typeof data !== "object") continue;
    const text = typeof data.text === "string" ? data.text : undefined;
    const category = isCategory(data.category) ? data.category : undefined;
    records.push({
      ...(text === undefined ? {} : { text }),
      ...(category === undefined ? {} : { category }),
    });
  }
  return records;
}

/**
 * Append one session-level remark. Surrounding whitespace is discarded and
 * blank text is recorded as absent; an entry with neither text nor category is
 * still recorded.
 */
export function recordSessionFeedback(session: Session, entry: FeedbackRecord): FeedbackRecord {
  if (entry.category !== undefined && !isCategory(entry.category)) {
    throw new TypeError(`Invalid feedback category "${String(entry.category)}".`);
  }
  const text = entry.text?.trim();
  const record: FeedbackRecord = {
    ...(text ? { text } : {}),
    ...(entry.category === undefined ? {} : { category: entry.category }),
  };
  session.append("feedback/record", record);
  return record;
}

/**
 * Canonical session-log feedback for finalized assistant messages, with
 * session-level remarks appended to the same log.
 */
export class FeedbackService extends Service {
  static provide = "feedback";

  private readonly maxNoteBytes: number;

  constructor(ctx: Context, options: { maxNoteBytes?: number } = {}) {
    super(ctx);
    const maxNoteBytes = options.maxNoteBytes ?? DEFAULT_MAX_NOTE_BYTES;
    if (!Number.isSafeInteger(maxNoteBytes) || maxNoteBytes < 1) {
      throw new TypeError("feedback maxNoteBytes must be a positive safe integer");
    }
    this.maxNoteBytes = maxNoteBytes;
  }

  /** Current per-message feedback, in first-creation order. */
  listMessages(session: Session): MessageFeedbackListResult {
    return success({ items: currentMessageFeedback(session) });
  }

  /** Create or replace feedback after checking its current version. */
  putMessage(session: Session, request: MessageFeedbackPutRequest): MessageFeedbackPutResult {
    const note = this.resolveNote(request.note);
    if (!note.ok) return rejected(note.error);
    if (!this.isAssistantMessage(session, request.messageId)) {
      return rejected({
        code: "target-not-found",
        sessionId: session.id,
        messageId: request.messageId,
      });
    }

    const existing = currentMessageFeedback(session).find(
      (item) => item.messageId === request.messageId,
    );
    const observed = existing?.version ?? null;
    if (request.ifVersion !== observed) {
      return rejected(this.versionConflict(existing ?? null));
    }
    if (
      existing !== undefined &&
      existing.rating === request.rating &&
      existing.note === note.value &&
      existing.category === request.category
    ) {
      return success(snapshotItem(existing));
    }

    const now = Date.now();
    const item: MessageFeedbackItem = {
      messageId: request.messageId,
      rating: request.rating,
      ...(note.value === undefined ? {} : { note: note.value }),
      ...(request.category === undefined ? {} : { category: request.category }),
      version: randomUuid() as MessageFeedbackVersion,
      createdAt: existing?.createdAt ?? now,
      updatedAt: existing === undefined ? now : Math.max(now, existing.updatedAt),
    };
    session.append("feedback/message-put", {
      sessionId: session.id,
      item,
    });
    this.ctx.emit("feedback/message-updated", {
      sessionId: session.id,
      messageId: item.messageId,
      rating: item.rating,
    });
    return success(snapshotItem(item));
  }

  /** Delete one item after checking its version; absence succeeds without an event. */
  deleteMessage(session: Session, request: MessageFeedbackDeleteRequest): MessageFeedbackDeleteResult {
    const existing = currentMessageFeedback(session).find(
      (item) => item.messageId === request.messageId,
    );
    if (existing !== undefined) {
      if (request.ifVersion !== existing.version) {
        return rejected(this.versionConflict(existing));
      }
      session.append("feedback/message-delete", {
        sessionId: session.id,
        messageId: request.messageId,
      });
      this.ctx.emit("feedback/message-deleted", {
        sessionId: session.id,
        messageId: request.messageId,
      });
    }
    return success({ absent: true });
  }

  /** Append one session-level remark and notify observers. */
  record(session: Session, entry: FeedbackRecord): FeedbackRecord {
    const record = recordSessionFeedback(session, entry);
    this.ctx.emit("feedback/session-recorded", {
      sessionId: session.id,
      record,
    });
    return record;
  }

  /** Current session-level remarks in append order. */
  listSession(session: Session): FeedbackRecord[] {
    return listSessionFeedback(session);
  }

  private isAssistantMessage(session: Session, messageId: string): boolean {
    return session.log.all().some((event: SessionEvent) => {
      if (event.type !== "assistant/message") return false;
      return deriveEventMessage(event)?.id === messageId;
    });
  }

  private resolveNote(
    note: string | undefined,
  ): Success<string | undefined> | Rejected<MessageFeedbackNoteBlank | MessageFeedbackNoteTooLarge> {
    if (note === undefined) return success(undefined);
    if (note.trim().length === 0) return rejected({ code: "note-blank" });
    const actualBytes = Buffer.byteLength(note, "utf8");
    if (actualBytes > this.maxNoteBytes) {
      return rejected({
        code: "note-too-large",
        maxBytes: this.maxNoteBytes,
        actualBytes,
      });
    }
    return success(note);
  }

  private versionConflict(
    current: MessageFeedbackItem | null,
  ): MessageFeedbackVersionConflict {
    return { code: "version-conflict", current: current === null ? null : snapshotItem(current) };
  }
}
