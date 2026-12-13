/**
 * Public type vocabulary for workspace records.
 *
 * A workspace is a stable identity over one existing directory. The id is a
 * generated value, never the path, so moving or re-canonicalizing a path cannot
 * change which workspace a reference points at.
 *
 * @module legion/workspace/types
 */

import type { SessionHeader } from "../session/types.js";
import type { SessionId, WorkspaceId } from "../kernel/brand.js";

/** One durable workspace record. */
export interface WorkspaceRecord {
  /** Stable generated identity. */
  id: WorkspaceId;
  /** Canonical absolute directory path. */
  path: string;
  /** Display title; duplicates across workspaces are allowed. */
  title: string;
  /** Header-validated sessions in manual display order. */
  sessionIds: SessionId[];
  /** ISO-8601 creation instant. */
  createdAt: string;
  /** ISO-8601 instant of the last durable mutation. */
  updatedAt: string;
}

/** Live directory state of one workspace. */
export type WorkspaceStatus = "ok" | "missing-dir";

/** Wire shape persisted by the JSON storage backend. */
export interface WorkspaceState {
  version: 1;
  defaultWorkspaceId?: WorkspaceId;
  workspaces: WorkspaceRecord[];
}

export interface WorkspaceServiceOptions {
  /** Storage backend used to persist records; in-memory only when omitted. */
  storage?: {
    read<T = unknown>(key: string): Promise<T | undefined>;
    write(key: string, value: unknown): Promise<void>;
  };
  /** Storage key; defaults to `workspace`. */
  storageKey?: string;
  /** Session store used to validate and list attached session headers. */
  sessions?: {
    load(id: SessionId): Promise<{ header: SessionHeader }>;
  };
}
