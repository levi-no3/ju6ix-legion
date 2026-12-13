export interface SessionQuerySummary {
  id: string;
  title?: string;
  cwd?: string;
  parentSession?: string;
  createdAt: number;
  /** Latest event time, or the creation time for an empty session. */
  updatedAt: number;
  eventCount: number;
}

export interface SessionSearchRequest {
  /** Literal text to find (not a regular expression). */
  text: string;
  /** Restrict the search to one session. */
  sessionId?: string;
  /** Maximum hits to return; defaults to 50 and is clamped to 500. */
  limit?: number;
  caseSensitive?: boolean;
}

export interface SessionQueryHit {
  sessionId: string;
  seq: number;
  time: number;
  type: string;
  /** Matching excerpt with ellipses around the hit. */
  snippet: string;
}

export type SessionExportFormat = "markdown" | "jsonl" | "json";

export interface SessionExportRequest {
  sessionId: string;
  /** Defaults to `markdown`. */
  format?: SessionExportFormat;
}
