/**
 * Public Agent Team identities, durable task snapshots, and request values.
 *
 * A team is rooted at one top-level session; every child session (subagent)
 * shares the Lead's task board. Tasks form a dependency DAG with
 * compare-and-set revisions so concurrent agents cannot silently overwrite
 * each other's transitions.
 *
 * @module legion/team/types
 */

import type { SessionId, TeamTaskId } from "../kernel/brand.js";

/** Durable task lifecycle. */
export type TeamTaskStatus = "pending" | "in_progress" | "completed" | "deleted";

/** Whole durable task snapshot; every mutation increments {@link revision}. */
export interface TeamTaskSnapshot {
  readonly id: TeamTaskId;
  readonly revision: number;
  readonly subject: string;
  readonly description: string;
  readonly status: TeamTaskStatus;
  readonly ownerId?: SessionId;
  /** Agent name captured at assignment. */
  readonly ownerName?: string;
  readonly blockedBy: TeamTaskId[];
  readonly writeScopes: string[];
}

/** Runtime-enriched task view returned to tools and hosts. */
export interface TeamTaskView {
  readonly id: TeamTaskId;
  readonly revision: number;
  readonly subject: string;
  readonly description: string;
  readonly status: TeamTaskStatus;
  readonly blockedBy: TeamTaskId[];
  readonly writeScopes: string[];
  readonly ownerId?: SessionId;
  readonly ownerName?: string;
  /** Pending and every blocker completed. */
  readonly ready: boolean;
  readonly writeScopeWarnings: string[];
}

/** Caller identity used for task authorization. */
export interface TeamActor {
  id: SessionId;
  name?: string;
  /** The Lead may mutate any task and reassign ownership. */
  lead?: boolean;
}

/** Input for creating one shared task. */
export interface CreateTeamTaskRequest {
  readonly subject: string;
  readonly description: string;
  readonly blockedBy?: readonly TeamTaskId[];
  readonly writeScopes?: readonly string[];
}

/** Roster role of one team member. */
export type TeamMemberRole = "lead" | "teammate";

/** One durable roster entry. */
export interface TeamMemberSnapshot {
  readonly id: SessionId;
  readonly name: string;
  readonly description: string;
  readonly role: TeamMemberRole;
  readonly joinedAt: number;
}

/** Input for adding one roster member. */
export interface AddTeamMemberRequest {
  readonly id: SessionId;
  readonly name: string;
  readonly description?: string;
  readonly role?: TeamMemberRole;
}

/** Supported task mutation actions. */
export type TeamTaskAction =
  | "claim"
  | "release"
  | "edit"
  | "set_dependencies"
  | "complete"
  | "reopen"
  | "reassign"
  | "delete";

/** Compare-and-set mutation of one shared task. */
export interface UpdateTeamTaskRequest {
  readonly taskId: TeamTaskId;
  readonly expectedRevision: number;
  readonly action: TeamTaskAction;
  readonly subject?: string;
  readonly description?: string;
  readonly blockedBy?: readonly TeamTaskId[];
  readonly writeScopes?: readonly string[];
  readonly owner?: SessionId;
  readonly ownerName?: string;
}

/** Service defaults and deployment limits. */
export interface TeamServiceOptions {
  /** Maximum non-deleted tasks retained by one team; defaults to 128. */
  maxTasks?: number;
  /** Maximum roster members retained by one team; defaults to 64. */
  maxMembers?: number;
  /** Clock used for roster join times; defaults to `Date.now`. */
  now?: () => number;
  /** Storage backend used to persist boards; in-memory only when omitted. */
  storage?: {
    read<T = unknown>(key: string): Promise<T | undefined>;
    write(key: string, value: unknown): Promise<void>;
  };
  /** Storage key; defaults to `team`. */
  storageKey?: string;
}

/** Persisted board of one team. */
export interface TeamState {
  enabled: boolean;
  nextTaskNumber: number;
  tasks: TeamTaskSnapshot[];
  members: TeamMemberSnapshot[];
}

/** Wire shape persisted by the JSON storage backend. */
export interface TeamPersistedState {
  version: 1;
  teams: Record<string, TeamState>;
}
