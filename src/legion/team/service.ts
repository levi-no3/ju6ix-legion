import type { Context } from "../kernel/context.js";
import { asTeamTaskId, type SessionId, type TeamTaskId } from "../kernel/brand.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import { TEAM_ERROR_CODES, TeamError } from "./errors.js";
import { assertTaskGraphCandidate } from "./task-graph.js";
import { projectTaskView, taskReady } from "./task-view.js";
import { requiredText, writeScope } from "./validation.js";
import type {
  AddTeamMemberRequest,
  CreateTeamTaskRequest,
  TeamActor,
  TeamMemberSnapshot,
  TeamPersistedState,
  TeamServiceOptions,
  TeamState,
  TeamTaskSnapshot,
  TeamTaskView,
  UpdateTeamTaskRequest,
} from "./types.js";

const DEFAULT_MAX_TASKS = 128;
const DEFAULT_MAX_MEMBERS = 64;
const STATUSES = new Set(["pending", "in_progress", "completed", "deleted"]);

function freshTeam(): TeamState {
  return { enabled: false, nextTaskNumber: 1, tasks: [], members: [] };
}

function isTaskSnapshot(value: unknown): value is TeamTaskSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const task = value as Partial<TeamTaskSnapshot>;
  return (
    typeof task.id === "string" &&
    typeof task.revision === "number" &&
    Number.isSafeInteger(task.revision) &&
    task.revision >= 1 &&
    typeof task.subject === "string" &&
    typeof task.description === "string" &&
    typeof task.status === "string" &&
    STATUSES.has(task.status) &&
    Array.isArray(task.blockedBy) &&
    task.blockedBy.every((id) => typeof id === "string") &&
    Array.isArray(task.writeScopes) &&
    task.writeScopes.every((scope) => typeof scope === "string") &&
    (task.ownerId === undefined || typeof task.ownerId === "string") &&
    (task.ownerName === undefined || typeof task.ownerName === "string")
  );
}

function isPersistedState(value: unknown): value is TeamPersistedState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Partial<TeamPersistedState>;
  if (state.version !== 1 || !state.teams || typeof state.teams !== "object") return false;
  return Object.values(state.teams).every(
    (team) =>
      team &&
      typeof team === "object" &&
      typeof team.enabled === "boolean" &&
      typeof team.nextTaskNumber === "number" &&
      Number.isSafeInteger(team.nextTaskNumber) &&
      team.nextTaskNumber >= 1 &&
      Array.isArray(team.tasks) &&
      team.tasks.every(isTaskSnapshot),
  );
}

function isMemberSnapshot(value: unknown): value is TeamMemberSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const member = value as Partial<TeamMemberSnapshot>;
  return (
    typeof member.id === "string" &&
    typeof member.name === "string" &&
    typeof member.description === "string" &&
    (member.role === "lead" || member.role === "teammate") &&
    typeof member.joinedAt === "number" &&
    Number.isSafeInteger(member.joinedAt)
  );
}

function withoutOwner(task: TeamTaskSnapshot): TeamTaskSnapshot {
  const { ownerId: _ownerId, ownerName: _ownerName, ...rest } = task;
  return rest;
}

/**
 * Agent Team task board: one dependency-aware task DAG per team, with
 * compare-and-set revisions, owner authorization, and optional JSON
 * persistence.
 *
 * Mutations for one team are serialized so two agents claiming the same task
 * cannot both observe the same revision and commit.
 */
export class TeamService extends Service {
  static provide = "team";

  private readonly maxTasks: number;
  private readonly maxMembers: number;
  private readonly now: () => number;
  private readonly storage: TeamServiceOptions["storage"];
  private readonly storageKey: string;
  private readonly teams = new Map<string, TeamState>();
  private readonly tails = new Map<string, Promise<unknown>>();
  private loaded = false;
  private loading: Promise<void> | undefined;

  constructor(ctx: Context, options: TeamServiceOptions = {}) {
    super(ctx);
    this.maxTasks = options.maxTasks ?? DEFAULT_MAX_TASKS;
    this.maxMembers = options.maxMembers ?? DEFAULT_MAX_MEMBERS;
    this.now = options.now ?? Date.now;
    this.storage = options.storage;
    this.storageKey = options.storageKey ?? "team";
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = (async () => {
        if (this.storage) {
          const state = await this.storage.read<unknown>(this.storageKey);
          if (state !== undefined) {
            if (!isPersistedState(state)) {
              throw new HarnessError(
                "TEAM_STATE_INVALID",
                `Team state under "${this.storageKey}" is not a version 1 board set.`,
              );
            }
            for (const [teamId, team] of Object.entries(state.teams)) {
              this.teams.set(teamId, {
                enabled: team.enabled,
                nextTaskNumber: team.nextTaskNumber,
                tasks: team.tasks.map((task) => ({
                  ...task,
                  blockedBy: [...task.blockedBy],
                  writeScopes: [...task.writeScopes],
                })),
                members: Array.isArray(team.members)
                  ? team.members.filter(isMemberSnapshot).map((member) => ({ ...member }))
                  : [],
              });
            }
          }
        }
        this.loaded = true;
      })();
    }
    await this.loading;
  }

  private async persist(): Promise<void> {
    if (!this.storage) return;
    const teams: Record<string, TeamState> = {};
    for (const [teamId, team] of this.teams) {
      teams[teamId] = {
        enabled: team.enabled,
        nextTaskNumber: team.nextTaskNumber,
        tasks: team.tasks,
        members: team.members,
      };
    }
    await this.storage.write(this.storageKey, { version: 1, teams });
  }

  /** Serialize one mutation for a team behind its predecessors. */
  private serial<T>(teamId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(teamId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    this.tails.set(
      teamId,
      run.catch(() => undefined),
    );
    return run;
  }

  private state(teamId: string): TeamState {
    let team = this.teams.get(teamId);
    if (!team) {
      team = freshTeam();
      this.teams.set(teamId, team);
    }
    return team;
  }

  private enabledState(teamId: string): TeamState {
    const team = this.state(teamId);
    if (!team.enabled) {
      throw new TeamError(
        `Agent Teams are not enabled for session "${teamId}".`,
        TEAM_ERROR_CODES.disabled,
      );
    }
    return team;
  }

  /** Enable team task tooling for one root session. */
  async enable(teamId: string): Promise<void> {
    await this.ensureLoaded();
    await this.serial(teamId, async () => {
      const team = this.state(teamId);
      if (!team.enabled) {
        team.enabled = true;
        await this.persist();
        this.ctx.emit("team/enabled", { teamId });
      }
    });
  }

  /** Disable team task tooling; the board is retained. */
  async disable(teamId: string): Promise<void> {
    await this.ensureLoaded();
    await this.serial(teamId, async () => {
      const team = this.state(teamId);
      if (team.enabled) {
        team.enabled = false;
        await this.persist();
        this.ctx.emit("team/disabled", { teamId });
      }
    });
  }

  /** Whether the team has task tooling enabled. */
  async isEnabled(teamId: string): Promise<boolean> {
    await this.ensureLoaded();
    return this.state(teamId).enabled;
  }

  /** Add one roster member; the id and name must be unique within the team. */
  async addMember(
    teamId: string,
    request: AddTeamMemberRequest,
  ): Promise<TeamMemberSnapshot> {
    await this.ensureLoaded();
    return this.serial(teamId, async () => {
      const team = this.enabledState(teamId);
      if (team.members.length >= this.maxMembers) {
        throw new TeamError(
          `Team member limit ${this.maxMembers} reached.`,
          TEAM_ERROR_CODES.limit,
        );
      }
      const id = request.id.trim() as SessionId;
      if (id.length === 0) {
        throw new TeamError("Team member id must be non-empty.", TEAM_ERROR_CODES.invalidArgument);
      }
      if (team.members.some((member) => member.id === id)) {
        throw new TeamError(
          `Team member "${id}" already exists.`,
          TEAM_ERROR_CODES.invalidArgument,
        );
      }
      const member: TeamMemberSnapshot = {
        id,
        name: requiredText(request.name, "name", 120),
        description: (request.description ?? "").trim().slice(0, 2_000),
        role: request.role ?? "teammate",
        joinedAt: this.now(),
      };
      team.members.push(member);
      await this.persist();
      this.ctx.emit("team/member-added", { teamId, member });
      return { ...member };
    });
  }

  /** Roster members in join order. */
  async members(teamId: string): Promise<TeamMemberSnapshot[]> {
    await this.ensureLoaded();
    const team = this.enabledState(teamId);
    return team.members.map((member) => ({ ...member }));
  }

  /** Remove one roster member; returns false when it was absent. */
  async removeMember(teamId: string, memberId: string): Promise<boolean> {
    await this.ensureLoaded();
    return this.serial(teamId, async () => {
      const team = this.enabledState(teamId);
      const index = team.members.findIndex((member) => member.id === memberId);
      if (index < 0) return false;
      team.members.splice(index, 1);
      await this.persist();
      this.ctx.emit("team/member-removed", { teamId, memberId });
      return true;
    });
  }

  /** Create one unowned pending task. */
  async create(teamId: string, request: CreateTeamTaskRequest): Promise<TeamTaskView> {
    await this.ensureLoaded();
    return this.serial(teamId, async () => {
      const team = this.enabledState(teamId);
      const active = team.tasks.filter((task) => task.status !== "deleted").length;
      if (active >= this.maxTasks) {
        throw new TeamError(
          `Team task limit ${this.maxTasks} reached.`,
          TEAM_ERROR_CODES.limit,
        );
      }
      const id = asTeamTaskId(`task-${team.nextTaskNumber}`);
      if (team.tasks.some((task) => task.id === id)) {
        throw new TeamError("Team task id space exhausted.", TEAM_ERROR_CODES.limit);
      }
      const task: TeamTaskSnapshot = {
        id,
        revision: 1,
        subject: requiredText(request.subject, "subject", 200),
        description: requiredText(request.description, "description", 16_384),
        status: "pending",
        blockedBy: this.dependencies(request.blockedBy ?? []),
        writeScopes: this.writeScopes(request.writeScopes ?? []),
      };
      assertTaskGraphCandidate(team.tasks, task);
      team.nextTaskNumber += 1;
      team.tasks.push(task);
      await this.persist();
      this.ctx.emit("team/task-created", { teamId, taskId: task.id });
      return projectTaskView(team, task);
    });
  }

  /** One task, including a deleted tombstone. */
  async get(teamId: string, taskId: TeamTaskId): Promise<TeamTaskView> {
    await this.ensureLoaded();
    const team = this.enabledState(teamId);
    const task = team.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new TeamError(
        `Team task "${taskId}" was not found.`,
        TEAM_ERROR_CODES.taskNotFound,
      );
    }
    return projectTaskView(team, task);
  }

  /** Current non-deleted tasks in creation order. */
  async list(teamId: string): Promise<TeamTaskView[]> {
    await this.ensureLoaded();
    const team = this.enabledState(teamId);
    return team.tasks
      .filter((task) => task.status !== "deleted")
      .map((task) => projectTaskView(team, task));
  }

  /** Compare-and-set one authorized task transition. */
  async update(
    teamId: string,
    request: UpdateTeamTaskRequest,
    actor: TeamActor,
  ): Promise<TeamTaskView> {
    await this.ensureLoaded();
    return this.serial(teamId, async () => {
      const team = this.enabledState(teamId);
      const current = team.tasks.find((task) => task.id === request.taskId);
      if (!current) {
        throw new TeamError(
          `Team task "${request.taskId}" was not found.`,
          TEAM_ERROR_CODES.taskNotFound,
        );
      }
      if (current.revision !== request.expectedRevision) {
        throw new TeamError(
          `Stale team task "${current.id}" revision ${request.expectedRevision}; current revision is ${current.revision}.`,
          TEAM_ERROR_CODES.staleRevision,
        );
      }
      if (current.status === "deleted") {
        throw new TeamError(
          `Team task "${current.id}" is deleted.`,
          TEAM_ERROR_CODES.taskDeleted,
        );
      }

      const lead = actor.lead === true;
      const owner = current.ownerId === actor.id;
      const authorizeOwner = (): void => {
        if (!lead && !owner) {
          throw new TeamError(
            "Task mutation requires its owner or the Team Lead.",
            TEAM_ERROR_CODES.unauthorized,
          );
        }
      };

      let next: TeamTaskSnapshot;
      switch (request.action) {
        case "claim": {
          if (current.ownerId !== undefined && current.ownerId !== actor.id) {
            throw new TeamError(
              `Team task "${current.id}" is owned by another member.`,
              TEAM_ERROR_CODES.alreadyClaimed,
            );
          }
          if (current.status !== "pending") {
            throw new TeamError(
              `Team task "${current.id}" is ${current.status}; claim requires pending.`,
              TEAM_ERROR_CODES.blocked,
            );
          }
          if (!taskReady(team, current)) {
            throw new TeamError(
              `Team task "${current.id}" has unfinished dependencies; complete them before claiming.`,
              TEAM_ERROR_CODES.blocked,
            );
          }
          next = {
            ...withoutOwner(current),
            status: "in_progress",
            ownerId: actor.id,
            ...(actor.name === undefined ? {} : { ownerName: actor.name }),
          };
          break;
        }
        case "release": {
          authorizeOwner();
          if (current.status !== "in_progress") {
            throw new TeamError(
              "Only an in-progress task can be released.",
              TEAM_ERROR_CODES.invalidTransition,
            );
          }
          next = withoutOwner({ ...current, status: "pending" });
          break;
        }
        case "edit": {
          authorizeOwner();
          if (
            request.subject === undefined &&
            request.description === undefined &&
            request.writeScopes === undefined
          ) {
            throw new TeamError(
              "Task edit requires subject, description, or write_scopes.",
              TEAM_ERROR_CODES.invalidArgument,
            );
          }
          next = {
            ...current,
            ...(request.subject === undefined
              ? {}
              : { subject: requiredText(request.subject, "subject", 200) }),
            ...(request.description === undefined
              ? {}
              : { description: requiredText(request.description, "description", 16_384) }),
            ...(request.writeScopes === undefined
              ? {}
              : { writeScopes: this.writeScopes(request.writeScopes) }),
          };
          break;
        }
        case "set_dependencies": {
          authorizeOwner();
          if (request.blockedBy === undefined) {
            throw new TeamError(
              "set_dependencies requires blocked_by.",
              TEAM_ERROR_CODES.invalidArgument,
            );
          }
          next = { ...current, blockedBy: this.dependencies(request.blockedBy) };
          break;
        }
        case "complete": {
          authorizeOwner();
          if (current.status !== "in_progress") {
            throw new TeamError(
              "Only an in-progress task can complete.",
              TEAM_ERROR_CODES.invalidTransition,
            );
          }
          next = { ...current, status: "completed" };
          break;
        }
        case "reopen": {
          authorizeOwner();
          if (current.status !== "completed") {
            throw new TeamError(
              "Only a completed task can reopen.",
              TEAM_ERROR_CODES.invalidTransition,
            );
          }
          next = withoutOwner({ ...current, status: "pending" });
          break;
        }
        case "reassign": {
          if (!lead) {
            throw new TeamError(
              "Only the Team Lead can reassign tasks.",
              TEAM_ERROR_CODES.leadRequired,
            );
          }
          if (current.status !== "pending" && current.status !== "in_progress") {
            throw new TeamError(
              "Only a pending or in-progress task can be reassigned.",
              TEAM_ERROR_CODES.invalidTransition,
            );
          }
          if (request.owner === undefined) {
            next = withoutOwner({ ...current, status: "pending" });
            break;
          }
          if (!taskReady(team, current)) {
            throw new TeamError(
              `Team task "${current.id}" is blocked.`,
              TEAM_ERROR_CODES.blocked,
            );
          }
          next = {
            ...withoutOwner(current),
            status: "in_progress",
            ownerId: request.owner,
            ...(request.ownerName === undefined ? {} : { ownerName: request.ownerName }),
          };
          break;
        }
        case "delete": {
          authorizeOwner();
          const dependent = team.tasks.find(
            (task) =>
              task.status !== "deleted" &&
              task.id !== current.id &&
              task.blockedBy.includes(current.id),
          );
          if (dependent) {
            throw new TeamError(
              `Team task "${current.id}" still blocks "${dependent.id}".`,
              TEAM_ERROR_CODES.hasDependents,
            );
          }
          next = { ...current, status: "deleted" };
          break;
        }
        default:
          throw new TeamError(
            `Unsupported task action ${JSON.stringify(request.action)}.`,
            TEAM_ERROR_CODES.invalidArgument,
          );
      }

      const revised: TeamTaskSnapshot = { ...next, revision: current.revision + 1 };
      assertTaskGraphCandidate(
        team.tasks.filter((task) => task.id !== current.id),
        revised,
      );
      const index = team.tasks.indexOf(current);
      team.tasks[index] = revised;
      await this.persist();
      this.ctx.emit("team/task-updated", {
        teamId,
        taskId: revised.id,
        revision: revised.revision,
        status: revised.status,
      });
      return projectTaskView(team, revised);
    });
  }

  private dependencies(ids: readonly TeamTaskId[]): TeamTaskId[] {
    return ids.map((id) => {
      if (typeof id !== "string" || id.length === 0) {
        throw new TeamError(
          "blocked_by must contain non-empty task ids.",
          TEAM_ERROR_CODES.invalidArgument,
        );
      }
      return asTeamTaskId(id);
    });
  }

  private writeScopes(scopes: readonly string[]): string[] {
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const scope of scopes) {
      if (typeof scope !== "string") {
        throw new TeamError(
          "write_scopes must contain strings.",
          TEAM_ERROR_CODES.invalidArgument,
        );
      }
      const value = writeScope(scope);
      if (!seen.has(value)) {
        seen.add(value);
        normalized.push(value);
      }
    }
    return normalized;
  }
}
