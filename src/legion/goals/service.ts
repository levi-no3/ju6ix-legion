import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import type { LegionTool } from "../tools/registry.js";
import { asObject, InputError } from "../../tools/input.js";
import type { GoalId, GoalInput, GoalRecord, GoalStatus } from "./types.js";

const STATUSES: GoalStatus[] = ["active", "paused", "completed", "failed", "cancelled"];

function now(): number { return Date.now(); }

export class GoalService extends Service {
  static provide = "goals";

  private readonly goals = new Map<string, GoalRecord>();

  constructor(ctx: Context) {
    super(ctx);
  }

  create(sessionId: string, input: GoalInput): GoalRecord {
    const title = input.title?.trim();
    const objective = input.objective?.trim();
    if (!title) throw new InputError("Goal title is required.");
    if (!objective) throw new InputError("Goal objective is required.");
    const record: GoalRecord = {
      id: randomUuid() as GoalId,
      sessionId,
      title,
      objective,
      status: "active",
      progress: 0,
      notes: [],
      createdAt: now(),
      updatedAt: now(),
    };
    this.goals.set(record.id, record);
    this.ctx.emit("goal/created", { id: record.id, sessionId });
    return { ...record, notes: [...record.notes] };
  }

  get(id: string): GoalRecord | undefined {
    const found = this.goals.get(id);
    return found ? { ...found, notes: [...found.notes] } : undefined;
  }

  list(sessionId?: string): GoalRecord[] {
    return [...this.goals.values()]
      .filter((goal) => !sessionId || goal.sessionId === sessionId)
      .map((goal) => ({ ...goal, notes: [...goal.notes] }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  update(id: string, patch: { status?: GoalStatus; progress?: number; note?: string }): GoalRecord {
    const goal = this.goals.get(id);
    if (!goal) throw new Error(`Goal "${id}" was not found.`);
    if (patch.status !== undefined) {
      if (!STATUSES.includes(patch.status)) throw new InputError(`Invalid goal status "${patch.status}".`);
      goal.status = patch.status;
      if (patch.status === "completed") goal.progress = 100;
    }
    if (patch.progress !== undefined) {
      if (!Number.isFinite(patch.progress) || patch.progress < 0 || patch.progress > 100) {
        throw new InputError("Goal progress must be between 0 and 100.");
      }
      goal.progress = Math.round(patch.progress);
      if (goal.progress === 100 && goal.status === "active") goal.status = "completed";
    }
    if (patch.note?.trim()) goal.notes.push(patch.note.trim());
    goal.updatedAt = now();
    this.ctx.emit("goal/updated", { id, status: goal.status, progress: goal.progress });
    return { ...goal, notes: [...goal.notes] };
  }

  complete(id: string, note?: string): GoalRecord {
    return this.update(id, { status: "completed", progress: 100, note });
  }

  cancel(id: string, note?: string): GoalRecord {
    return this.update(id, { status: "cancelled", note });
  }

  activeForSession(sessionId: string): GoalRecord[] {
    return this.list(sessionId).filter((goal) => goal.status === "active");
  }

  clear(sessionId?: string): void {
    if (!sessionId) { this.goals.clear(); return; }
    for (const [id, goal] of this.goals) if (goal.sessionId === sessionId) this.goals.delete(id);
  }
}

export function renderGoal(goal: GoalRecord): string {
  return `${goal.title} [${goal.status} ${goal.progress}%] - ${goal.objective}`;
}

export function createGoalTool(service: GoalService): LegionTool {
  return {
    name: "goal",
    description: "Create, update, complete, or list session goals.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "list", "update", "complete"] },
        id: { type: "string" },
        title: { type: "string" },
        objective: { type: "string" },
        status: { type: "string", enum: STATUSES },
        progress: { type: "number", minimum: 0, maximum: 100 },
        note: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const action = args.action;
      const sessionId = ctx?.session?.id;
      if (action === "create") {
        if (typeof args.title !== "string" || typeof args.objective !== "string") throw new InputError('"title" and "objective" are required.');
        const goal = service.create(sessionId ?? "session", { title: args.title, objective: args.objective });
        return { content: renderGoal(goal), summary: `Goal created: ${goal.title}` };
      }
      if (action === "list") {
        const goals = service.list(sessionId);
        return { content: goals.length ? goals.map(renderGoal).join("\n") : "(no goals)", summary: `${goals.length} goal(s)` };
      }
      if (typeof args.id !== "string" || !args.id) throw new InputError('"id" is required for this action.');
      if (action === "complete") {
        const goal = service.complete(args.id, typeof args.note === "string" ? args.note : undefined);
        return { content: renderGoal(goal), summary: `Goal completed: ${goal.title}` };
      }
      if (action === "update") {
        const goal = service.update(args.id, {
          status: typeof args.status === "string" ? (args.status as GoalStatus) : undefined,
          progress: typeof args.progress === "number" ? args.progress : undefined,
          note: typeof args.note === "string" ? args.note : undefined,
        });
        return { content: renderGoal(goal), summary: `Goal updated: ${goal.title}` };
      }
      throw new InputError(`Unknown goal action "${String(action)}".`);
    },
  };
}
