import { promises as fs } from "node:fs";
import type { Context } from "../kernel/context.js";
import { asWorkspaceId, type SessionId, type WorkspaceId } from "../kernel/brand.js";
import { randomUuid } from "../kernel/crypto.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type { SessionHeader } from "../session/types.js";
import { defaultWorkspaceTitle, realpathNormalize } from "./paths.js";
import type {
  WorkspaceRecord,
  WorkspaceServiceOptions,
  WorkspaceState,
  WorkspaceStatus,
} from "./types.js";

export const WORKSPACE_ERROR_CODES = {
  notFound: "WORKSPACE_NOT_FOUND",
  duplicatePath: "WORKSPACE_DUPLICATE_PATH",
  invalidCwd: "WORKSPACE_INVALID_CWD",
  sessionUnknown: "WORKSPACE_SESSION_NOT_FOUND",
} as const;

function now(): string {
  return new Date().toISOString();
}

function clone(record: WorkspaceRecord): WorkspaceRecord {
  return { ...record, sessionIds: [...record.sessionIds] };
}

function isState(value: unknown): value is WorkspaceState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Partial<WorkspaceState>;
  return (
    state.version === 1 &&
    Array.isArray(state.workspaces) &&
    state.workspaces.every(
      (record) =>
        record &&
        typeof record === "object" &&
        typeof record.id === "string" &&
        typeof record.path === "string" &&
        typeof record.title === "string" &&
        Array.isArray(record.sessionIds) &&
        record.sessionIds.every((id) => typeof id === "string") &&
        typeof record.createdAt === "string" &&
        typeof record.updatedAt === "string",
    )
  );
}

/**
 * Workspace registry: stable identities over existing directories with an
 * ordered account of member sessions.
 *
 * Records persist atomically through the injected JSON storage backend; without
 * one the service is in-memory. Paths are canonicalized once at create time and
 * never rewritten, so an unavailable directory still reports its workspace with
 * `status() === "missing-dir"`.
 */
export class WorkspaceService extends Service {
  static provide = "workspace";

  private readonly storage: WorkspaceServiceOptions["storage"];
  private readonly storageKey: string;
  private readonly sessions: WorkspaceServiceOptions["sessions"];
  private records: WorkspaceRecord[] = [];
  private defaultId: WorkspaceId | undefined;
  private loaded = false;
  private loading: Promise<void> | undefined;

  constructor(ctx: Context, options: WorkspaceServiceOptions = {}) {
    super(ctx);
    this.storage = options.storage;
    this.storageKey = options.storageKey ?? "workspace";
    this.sessions = options.sessions;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = (async () => {
        if (this.storage) {
          const state = await this.storage.read<unknown>(this.storageKey);
          if (state !== undefined) {
            if (!isState(state)) {
              throw new HarnessError(
                "WORKSPACE_STATE_INVALID",
                `Workspace state under "${this.storageKey}" is not a version 1 record set.`,
              );
            }
            this.records = state.workspaces.map(clone);
            this.defaultId = state.defaultWorkspaceId;
          }
        }
        this.loaded = true;
      })();
    }
    await this.loading;
  }

  private snapshot(): WorkspaceRecord[] {
    return this.records.map(clone);
  }

  private async persist(): Promise<void> {
    if (!this.storage) return;
    const state: WorkspaceState = {
      version: 1,
      ...(this.defaultId === undefined ? {} : { defaultWorkspaceId: this.defaultId }),
      workspaces: this.snapshot(),
    };
    await this.storage.write(this.storageKey, state);
  }

  private require(id: string): WorkspaceRecord {
    const record = this.records.find((candidate) => candidate.id === id);
    if (!record) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.notFound,
        `Workspace "${id}" was not found.`,
      );
    }
    return record;
  }

  /**
   * Register one existing directory.
   * @param directory - Fully qualified path; canonicalized before storage.
   * @param title - Optional display title; defaults to the final path segment.
   */
  async create(directory: string, title?: string): Promise<WorkspaceRecord> {
    await this.ensureLoaded();
    const canonical = await realpathNormalize(directory);
    const stat = await fs.stat(canonical);
    if (!stat.isDirectory()) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.invalidCwd,
        `Workspace path "${directory}" is not a directory.`,
      );
    }
    if (this.records.some((record) => record.path === canonical)) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.duplicatePath,
        `A workspace already points at "${canonical}".`,
      );
    }
    const timestamp = now();
    const record: WorkspaceRecord = {
      id: asWorkspaceId(randomUuid()),
      path: canonical,
      title: title ?? defaultWorkspaceTitle(canonical),
      sessionIds: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.records.push(record);
    this.defaultId ??= record.id;
    await this.persist();
    this.ctx.emit("workspace/created", { id: record.id, path: canonical });
    return clone(record);
  }

  /** All workspaces in creation order. */
  async list(): Promise<WorkspaceRecord[]> {
    await this.ensureLoaded();
    return this.snapshot();
  }

  /** One workspace by identity. */
  async get(id: string): Promise<WorkspaceRecord> {
    await this.ensureLoaded();
    return clone(this.require(id));
  }

  /** The first-created workspace, retained as the default when available. */
  async defaultWorkspace(): Promise<WorkspaceRecord | undefined> {
    await this.ensureLoaded();
    const record = this.defaultId ? this.records.find((r) => r.id === this.defaultId) : undefined;
    return record ? clone(record) : undefined;
  }

  /** Remove one registration. The directory itself is never touched. */
  async remove(id: string): Promise<void> {
    await this.ensureLoaded();
    const index = this.records.findIndex((record) => record.id === id);
    if (index === -1) {
      throw new HarnessError(WORKSPACE_ERROR_CODES.notFound, `Workspace "${id}" was not found.`);
    }
    this.records.splice(index, 1);
    await this.persist();
    this.ctx.emit("workspace/removed", { id });
  }

  /** Replace the display title. Any string is accepted; duplicates are allowed. */
  async setTitle(id: string, title: string): Promise<WorkspaceRecord> {
    await this.ensureLoaded();
    const record = this.require(id);
    record.title = title;
    record.updatedAt = now();
    await this.persist();
    this.ctx.emit("workspace/updated", { id, title });
    return clone(record);
  }

  /** Whether the stored canonical path still exists as a directory. */
  async status(id: string): Promise<WorkspaceStatus> {
    await this.ensureLoaded();
    const record = this.require(id);
    try {
      return (await fs.stat(record.path)).isDirectory() ? "ok" : "missing-dir";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return "missing-dir";
      throw error;
    }
  }

  private async loadSession(sessionId: SessionId): Promise<SessionHeader> {
    if (!this.sessions) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.sessionUnknown,
        "No session store is configured for workspace membership.",
      );
    }
    try {
      return (await this.sessions.load(sessionId)).header;
    } catch (error) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.sessionUnknown,
        `Session "${sessionId}" could not be loaded.`,
        { cause: error },
      );
    }
  }

  /**
   * Validate that one session's stored cwd canonicalizes to the workspace path.
   * Missing or relative cwds reject; a not-yet-created directory rejects with
   * the underlying filesystem error.
   */
  private async sessionBelongs(record: WorkspaceRecord, sessionId: SessionId): Promise<void> {
    const header = await this.loadSession(sessionId);
    const cwd = header.cwd;
    if (!cwd) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.invalidCwd,
        `Session "${sessionId}" has no working directory and cannot join a workspace.`,
      );
    }
    let canonical: string;
    try {
      canonical = await realpathNormalize(cwd);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new HarnessError(WORKSPACE_ERROR_CODES.invalidCwd, error.message, { cause: error });
      }
      throw error;
    }
    if (canonical !== record.path) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.invalidCwd,
        `Session "${sessionId}" works in "${canonical}", not in workspace "${record.path}".`,
      );
    }
  }

  /**
   * Prepend a validated session to the workspace account. An already
   * accounted id resolves without writing.
   */
  async attachSession(id: string, sessionId: SessionId): Promise<WorkspaceRecord> {
    await this.ensureLoaded();
    const record = this.require(id);
    if (record.sessionIds.includes(sessionId)) return clone(record);
    await this.sessionBelongs(record, sessionId);
    record.sessionIds.unshift(sessionId);
    record.updatedAt = now();
    await this.persist();
    this.ctx.emit("workspace/session-attached", { id, sessionId });
    return clone(record);
  }

  /**
   * Move an accounted session before another accounted session.
   * Without an anchor the session appends; a no-op move writes nothing.
   */
  async insertSessionBefore(
    id: string,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<WorkspaceRecord> {
    await this.ensureLoaded();
    const record = this.require(id);
    const index = record.sessionIds.indexOf(sessionId);
    if (index === -1) {
      throw new HarnessError(
        WORKSPACE_ERROR_CODES.sessionUnknown,
        `Session "${sessionId}" is not attached to workspace "${id}".`,
      );
    }
    if (beforeSessionId === sessionId) return clone(record);

    const reordered = [...record.sessionIds];
    reordered.splice(index, 1);
    let target: number;
    if (beforeSessionId === undefined) {
      target = reordered.length;
    } else {
      target = reordered.indexOf(beforeSessionId);
      if (target === -1) {
        throw new HarnessError(
          WORKSPACE_ERROR_CODES.sessionUnknown,
          `Session "${beforeSessionId}" is not attached to workspace "${id}".`,
        );
      }
    }
    reordered.splice(target, 0, sessionId);
    const unchanged = reordered.every((value, position) => value === record.sessionIds[position]);
    if (!unchanged) {
      record.sessionIds = reordered;
      record.updatedAt = now();
      await this.persist();
      this.ctx.emit("workspace/session-moved", { id, sessionId });
    }
    return clone(record);
  }

  /** Detach an accounted session. Unknown ids resolve without writing. */
  async detachSession(id: string, sessionId: SessionId): Promise<WorkspaceRecord> {
    await this.ensureLoaded();
    const record = this.require(id);
    const index = record.sessionIds.indexOf(sessionId);
    if (index === -1) return clone(record);
    record.sessionIds.splice(index, 1);
    record.updatedAt = now();
    await this.persist();
    this.ctx.emit("workspace/session-detached", { id, sessionId });
    return clone(record);
  }

  /** Stored headers of the current members, in display order. */
  async sessionHeaders(id: string): Promise<readonly SessionHeader[]> {
    await this.ensureLoaded();
    const record = this.require(id);
    const headers: SessionHeader[] = [];
    for (const sessionId of record.sessionIds) {
      headers.push(await this.loadSession(sessionId));
    }
    return headers;
  }
}
