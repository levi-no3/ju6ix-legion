import { asSessionId } from "../kernel/brand.js";
import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type { SessionStore } from "../session/store.js";
import { sessionToJson, sessionToJsonl, sessionToMarkdown } from "./export.js";
import { eventText, sessionSearchSnippet } from "./text.js";
import type {
  SessionExportFormat,
  SessionExportRequest,
  SessionQueryHit,
  SessionQuerySummary,
  SessionSearchRequest,
} from "./types.js";

export const SESSION_QUERY_ERROR_CODES = {
  noStore: "SESSION_QUERY_NO_STORE",
  notFound: "SESSION_QUERY_SESSION_NOT_FOUND",
  invalidFormat: "SESSION_QUERY_INVALID_FORMAT",
} as const;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const FORMATS: readonly SessionExportFormat[] = ["markdown", "jsonl", "json"];

export interface SessionQueryServiceOptions {
  /** Store used when a caller does not pass one explicitly. */
  store?: SessionStore;
}

/**
 * Read-side session service: metadata summaries, literal full-text search
 * across event logs, and Markdown/JSONL/JSON export.
 */
export class SessionQueryService extends Service {
  static provide = "sessionQuery";

  readonly defaultStore: SessionStore | undefined;

  constructor(ctx: Context, options: SessionQueryServiceOptions = {}) {
    super(ctx);
    this.defaultStore = options.store;
  }

  private requireStore(store?: SessionStore): SessionStore {
    const resolved = store ?? this.defaultStore;
    if (!resolved) {
      throw new HarnessError(
        SESSION_QUERY_ERROR_CODES.noStore,
        "No session store is available.",
      );
    }
    return resolved;
  }

  /** Latest-event metadata for every session, newest first. */
  async summaries(store?: SessionStore): Promise<SessionQuerySummary[]> {
    const resolved = this.requireStore(store);
    const summaries: SessionQuerySummary[] = [];
    for (const header of resolved.list()) {
      const session = await resolved.load(header.id);
      const events = session.log.all();
      summaries.push({
        id: header.id,
        ...(header.title === undefined ? {} : { title: header.title }),
        ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
        ...(header.parentSession === undefined ? {} : { parentSession: header.parentSession }),
        createdAt: header.createdAt,
        updatedAt: events.length > 0 ? events[events.length - 1].time : header.createdAt,
        eventCount: events.length,
      });
    }
    return summaries;
  }

  /** Literal text search over event payloads, newest hits first. */
  async search(
    request: SessionSearchRequest,
    store?: SessionStore,
  ): Promise<SessionQueryHit[]> {
    const resolved = this.requireStore(store);
    const text = request.text?.trim();
    if (!text) throw new TypeError('"text" must be a non-empty string');
    const rawLimit = request.limit ?? DEFAULT_LIMIT;
    if (!Number.isFinite(rawLimit) || rawLimit < 1) {
      throw new TypeError('"limit" must be a positive number');
    }
    const limit = Math.min(MAX_LIMIT, Math.floor(rawLimit));
    const needle = request.caseSensitive ? text : text.toLowerCase();
    const hits: SessionQueryHit[] = [];

    for (const header of resolved.list()) {
      if (request.sessionId && header.id !== request.sessionId) continue;
      const session = await resolved.load(header.id);
      for (const event of session.log.all()) {
        const haystack = eventText(event);
        if (!haystack) continue;
        const target = request.caseSensitive ? haystack : haystack.toLowerCase();
        if (!target.includes(needle)) continue;
        hits.push({
          sessionId: header.id,
          seq: event.seq,
          time: event.time,
          type: event.type,
          snippet: sessionSearchSnippet(haystack, text, request.caseSensitive),
        });
      }
    }

    hits.sort(
      (left, right) =>
        right.time - left.time ||
        left.sessionId.localeCompare(right.sessionId) ||
        left.seq - right.seq,
    );
    return hits.slice(0, limit);
  }

  /** Export one session in the requested format. */
  async export(
    request: SessionExportRequest,
    store?: SessionStore,
  ): Promise<string> {
    const resolved = this.requireStore(store);
    const format = request.format ?? "markdown";
    if (!FORMATS.includes(format)) {
      throw new HarnessError(
        SESSION_QUERY_ERROR_CODES.invalidFormat,
        `Unsupported session export format "${String(format)}".`,
      );
    }
    if (typeof request.sessionId !== "string" || request.sessionId.trim() === "") {
      throw new TypeError('"sessionId" must be a non-empty string');
    }
    let session;
    try {
      session = await resolved.load(asSessionId(request.sessionId));
    } catch (error) {
      throw new HarnessError(
        SESSION_QUERY_ERROR_CODES.notFound,
        `Session "${request.sessionId}" could not be loaded.`,
        { cause: error },
      );
    }
    switch (format) {
      case "markdown":
        return sessionToMarkdown(session);
      case "jsonl":
        return sessionToJsonl(session);
      case "json":
        return sessionToJson(session);
    }
  }
}
