/**
 * Model-facing `schedule` tool over the reminder service.
 *
 * One tool with explicit actions keeps the surface small: create, list, view,
 * update, pause, resume, delete, run, and history. Tool arguments use the
 * snake_case convention shared with the other Legion tools.
 *
 * @module legion/reminder/tool
 */

import {
  asObject,
  capText,
  InputError,
  optionalBool,
  optionalString,
  requiredString,
} from "../../tools/input.js";
import { asSessionId } from "../kernel/brand.js";
import type { LegionTool } from "../tools/registry.js";
import type { ReminderService } from "./service.js";
import type {
  ReminderPatch,
  ReminderStatus,
  ReminderTimingInput,
} from "./types.js";

const MAX_TOOL_OUTPUT = 120_000;
const ACTIONS = [
  "create",
  "list",
  "view",
  "update",
  "pause",
  "resume",
  "delete",
  "run",
  "history",
] as const;
type ScheduleAction = (typeof ACTIONS)[number];

const STATUSES: readonly ReminderStatus[] = ["active", "paused", "ended"];

function actionOf(args: Record<string, unknown>): ScheduleAction {
  const action = requiredString(args, "action") as ScheduleAction;
  if (!ACTIONS.includes(action)) {
    throw new InputError(
      `"action" must be one of ${ACTIONS.join(", ")}.`,
    );
  }
  return action;
}

function integerArg(args: Record<string, unknown>, key: string): number {
  const raw = args[key];
  const value =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim().length > 0
        ? Number(raw)
        : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    throw new InputError(`"${key}" must be an integer.`);
  }
  return value;
}

function optionalInteger(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  if (args[key] === undefined || args[key] === null) return undefined;
  return integerArg(args, key);
}

function timingOf(args: Record<string, unknown>): ReminderTimingInput {
  const kind = requiredString(args, "kind");
  switch (kind) {
    case "after":
      return { kind, afterSeconds: integerArg(args, "after_seconds") };
    case "at": {
      const value = args.at;
      if (typeof value === "number") return { kind, at: value };
      if (typeof value === "string" && value.trim().length > 0) {
        const numeric = /^\d+$/.test(value.trim()) ? Number(value) : value;
        return { kind, at: numeric };
      }
      throw new InputError(
        '"at" must be an ISO-8601 date string or epoch milliseconds.',
      );
    }
    case "every":
      return { kind, everySeconds: integerArg(args, "every_seconds") };
    case "cron":
      return { kind, expression: requiredString(args, "expression") };
    default:
      throw new InputError(
        '"kind" must be one of after, at, every, or cron.',
      );
  }
}

function sessionIdArg(
  args: Record<string, unknown>,
  key: string,
): ReturnType<typeof asSessionId> | undefined {
  const value = optionalString(args, key);
  return value === undefined ? undefined : asSessionId(value);
}

function render(value: unknown): string {
  return capText(JSON.stringify(value, null, 2), MAX_TOOL_OUTPUT);
}

/** Create the shared `schedule` reminder tool. */
export function createScheduleTool(service: ReminderService): LegionTool {
  return {
    name: "schedule",
    description:
      "Create and manage durable reminders. A reminder stores a prompt and delivers it when due; " +
      "by default it targets the creating session, or pass session_id for another session. " +
      "Actions: create, list, view, update, pause, resume, delete, run (deliver now), and history. " +
      "Timing kinds: after (positive seconds), at (ISO date or epoch milliseconds), every " +
      "(fixed seconds, at least 60), and cron (five fields: minute hour dom month dow). " +
      "Only create or modify reminders at the user's explicit request.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ACTIONS },
        id: { type: "string", description: "Reminder id for view, update, or management actions." },
        title: { type: "string", description: "Short reminder name, at most 120 characters." },
        prompt: { type: "string", description: "Instruction delivered when the reminder fires." },
        kind: {
          type: "string",
          enum: ["after", "at", "every", "cron"],
          description: "Timing kind; required by create and by update when timing changes.",
        },
        after_seconds: { type: "integer", minimum: 1 },
        at: {
          type: "string",
          description: "Absolute future time as an ISO-8601 string or epoch milliseconds.",
        },
        every_seconds: { type: "integer", minimum: 60 },
        expression: {
          type: "string",
          description: "Five-field cron expression: minute hour dom month dow.",
        },
        session_id: {
          type: ["string", "null"],
          description: "Delivery target session; null clears an explicit target on update.",
        },
        active: {
          type: "boolean",
          description: "false pauses an active reminder; true resumes a paused one.",
        },
        status: { type: "string", enum: STATUSES },
        expected_revision: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1 },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(input) {
      const args = asObject(input);
      const action = actionOf(args);

      if (action === "create") {
        const sessionId = sessionIdArg(args, "session_id");
        const record = await service.create({
          title: requiredString(args, "title"),
          prompt: requiredString(args, "prompt"),
          timing: timingOf(args),
          ...(sessionId === undefined ? {} : { sessionId }),
        });
        return {
          content: render(record),
          summary: `Scheduled "${record.title}"`,
        };
      }

      if (action === "list") {
        const status = optionalString(args, "status");
        if (status !== undefined && !STATUSES.includes(status as ReminderStatus)) {
          throw new InputError(`"status" must be one of ${STATUSES.join(", ")}.`);
        }
        const sessionId = sessionIdArg(args, "session_id");
        const limit = optionalInteger(args, "limit");
        const records = await service.list({
          ...(status === undefined ? {} : { status: status as ReminderStatus }),
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(limit === undefined ? {} : { limit }),
        });
        return {
          content: render(records),
          summary: `${records.length} reminder(s)`,
        };
      }

      const id = requiredString(args, "id");

      if (action === "view") {
        const record = await service.get(id);
        return record === undefined
          ? { content: `Reminder "${id}" was not found.`, summary: "Reminder not found" }
          : { content: render(record), summary: record.title };
      }

      if (action === "update") {
        const patch: ReminderPatch = {};
        const title = optionalString(args, "title");
        if (title !== undefined) patch.title = title;
        const prompt = optionalString(args, "prompt");
        if (prompt !== undefined) patch.prompt = prompt;
        if (args.kind !== undefined) patch.timing = timingOf(args);
        if ("session_id" in args) {
          const value = args.session_id;
          if (value === null || value === "") {
            patch.sessionId = null;
          } else if (typeof value === "string") {
            patch.sessionId = asSessionId(value);
          } else {
            throw new InputError('"session_id" must be a string or null.');
          }
        }
        if (args.active !== undefined) patch.active = optionalBool(args, "active", true);
        if (Object.keys(patch).length === 0) {
          throw new InputError("update requires at least one changed field.");
        }
        const expectedRevision = optionalInteger(args, "expected_revision");
        const record = await service.update(
          id,
          patch,
          expectedRevision === undefined ? {} : { expectedRevision },
        );
        return {
          content: render(record),
          summary: `Updated "${record.title}"`,
        };
      }

      if (action === "pause") {
        const record = await service.pause(id);
        return { content: render(record), summary: `Paused "${record.title}"` };
      }

      if (action === "resume") {
        const record = await service.resume(id);
        return { content: render(record), summary: `Resumed "${record.title}"` };
      }

      if (action === "delete") {
        const deleted = await service.delete(id);
        return {
          content: render({ id, deleted }),
          summary: deleted ? "Reminder deleted" : "Reminder not found",
        };
      }

      if (action === "run") {
        const delivery = await service.runNow(id);
        return {
          content: render(delivery),
          summary: `Delivered "${delivery.title}"`,
        };
      }

      const limit = optionalInteger(args, "limit");
      const records = await service.deliveryHistory(
        id,
        limit === undefined ? undefined : limit,
      );
      return {
        content: render(records),
        summary: `${records.length} delivery record(s)`,
      };
    },
  };
}
