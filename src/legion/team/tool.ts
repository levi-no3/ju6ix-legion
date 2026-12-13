import type { LegionTool } from "../tools/registry.js";
import {
  asObject,
  capText,
  InputError,
  optionalString,
  requiredString,
} from "../../tools/input.js";
import { asSessionId, asTeamTaskId } from "../kernel/brand.js";
import type { TeamService } from "./service.js";
import type { TeamTaskAction, UpdateTeamTaskRequest } from "./types.js";

const MAX_TOOL_OUTPUT = 120_000;
const ACTIONS: readonly TeamTaskAction[] = [
  "claim",
  "release",
  "edit",
  "set_dependencies",
  "complete",
  "reopen",
  "reassign",
  "delete",
];

function stringArray(
  input: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new InputError(`"${key}" must be an array of strings`);
  }
  return value as string[];
}

function requiredInt(input: Record<string, unknown>, key: string): number {
  const value = input[key];
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(number) || !Number.isInteger(number)) {
    throw new InputError(`"${key}" must be an integer`);
  }
  return number;
}

/**
 * Shared Agent Team task-board tool. The calling session acts as the Team
 * Lead; the team defaults to the session's own id.
 */
export function createTeamTool(service: TeamService): LegionTool {
  return {
    name: "team",
    description:
      "Manage a shared Agent Team task board: enable, list, get, create, or update tasks. " +
      "Updates are compare-and-set with an expected revision.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["enable", "list", "get", "create", "update"],
        },
        team_id: { type: "string", description: "Team root session; defaults to this session." },
        task_id: { type: "string" },
        expected_revision: { type: "number", minimum: 1 },
        task_action: { type: "string", enum: ACTIONS },
        subject: { type: "string" },
        description: { type: "string" },
        blocked_by: { type: "array", items: { type: "string" } },
        write_scopes: { type: "array", items: { type: "string" } },
        owner_id: { type: "string" },
        owner_name: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const action = args.action;
      const session = ctx?.session;
      if (!session) throw new Error("The team tool requires a session context.");
      const teamId = optionalString(args, "team_id") ?? session.id;

      if (action === "enable") {
        await service.enable(teamId);
        return {
          content: `Agent Teams enabled for session ${teamId}.`,
          summary: "Team enabled",
        };
      }

      if (action === "list") {
        const tasks = await service.list(teamId);
        return {
          content: capText(JSON.stringify(tasks, null, 2), MAX_TOOL_OUTPUT),
          summary: `${tasks.length} task(s)`,
        };
      }

      if (action === "get") {
        const taskId = asTeamTaskId(requiredString(args, "task_id"));
        const task = await service.get(teamId, taskId);
        return {
          content: capText(JSON.stringify(task, null, 2), MAX_TOOL_OUTPUT),
          summary: `Task ${taskId} rev ${task.revision}`,
        };
      }

      if (action === "create") {
        const subject = requiredString(args, "subject");
        const description = requiredString(args, "description");
        const blockedBy = stringArray(args, "blocked_by");
        const writeScopes = stringArray(args, "write_scopes");
        const task = await service.create(teamId, {
          subject,
          description,
          ...(blockedBy === undefined ? {} : { blockedBy: blockedBy.map(asTeamTaskId) }),
          ...(writeScopes === undefined ? {} : { writeScopes }),
        });
        return {
          content: capText(JSON.stringify(task, null, 2), MAX_TOOL_OUTPUT),
          summary: `Created ${task.id}`,
        };
      }

      if (action === "update") {
        const taskId = asTeamTaskId(requiredString(args, "task_id"));
        const expectedRevision = requiredInt(args, "expected_revision");
        const taskAction = optionalString(args, "task_action");
        if (!taskAction || !ACTIONS.includes(taskAction as TeamTaskAction)) {
          throw new InputError(`"task_action" must be one of ${ACTIONS.join(", ")}.`);
        }
        const subject = optionalString(args, "subject");
        const description = optionalString(args, "description");
        const blockedBy = stringArray(args, "blocked_by");
        const writeScopes = stringArray(args, "write_scopes");
        const ownerId = optionalString(args, "owner_id");
        const ownerName = optionalString(args, "owner_name");

        const request: UpdateTeamTaskRequest = {
          taskId,
          expectedRevision,
          action: taskAction as TeamTaskAction,
          ...(subject === undefined ? {} : { subject }),
          ...(description === undefined ? {} : { description }),
          ...(blockedBy === undefined ? {} : { blockedBy: blockedBy.map(asTeamTaskId) }),
          ...(writeScopes === undefined ? {} : { writeScopes }),
          ...(ownerId === undefined ? {} : { owner: asSessionId(ownerId) }),
          ...(ownerName === undefined ? {} : { ownerName }),
        };
        const task = await service.update(teamId, request, {
          id: asSessionId(session.id),
          name: "lead",
          lead: true,
        });
        return {
          content: capText(JSON.stringify(task, null, 2), MAX_TOOL_OUTPUT),
          summary: `Updated ${task.id} to rev ${task.revision} (${task.status})`,
        };
      }

      throw new InputError(`Unknown team action ${JSON.stringify(action)}.`);
    },
  };
}
