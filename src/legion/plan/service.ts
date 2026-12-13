import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { Session } from "../session/session.js";
import type { SessionEvent } from "../session/types.js";
import type { LegionTool } from "../tools/registry.js";
import {
  asObject,
  capText,
  optionalString,
  requiredString,
} from "../../tools/input.js";
import type { InteractionService } from "../interaction/service.js";
import {
  DEFAULT_PLAN_GUIDANCE,
  PlanModeError,
  type PlanModeOptions,
  type PlanModeState,
} from "./types.js";

/** The model-facing tool that presents a finished plan for review. */
export const EXIT_PLAN_MODE_TOOL = "exit_plan_mode";

type SessionAppender = {
  append<T>(
    session: Session,
    type: string,
    data: T,
    time?: number,
  ): Promise<SessionEvent<T>>;
};

/**
 * Fold `plan/mode` events. The last event wins; `entered` remembers that plan
 * mode has ever been active in this session.
 */
export function foldPlanMode(events: readonly SessionEvent[]): PlanModeState {
  let active = false;
  let entered = false;
  for (const event of events) {
    if (event.type !== "plan/mode") continue;
    const data = event.data as { active?: unknown } | undefined;
    if (typeof data?.active !== "boolean") continue;
    active = data.active;
    if (active) entered = true;
  }
  return { active, entered };
}

/** First Markdown heading of a plan, used as a display title. */
export function planTitle(plan: string): string | undefined {
  for (const line of plan.split("\n")) {
    const match = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

/**
 * Session-scoped plan mode.
 *
 * State lives entirely in the session log; the service only validates config
 * and appends mode changes. When an optional session store is supplied, mode
 * events are written through it so they reach durable storage.
 */
export class PlanModeService extends Service {
  static provide = "plan";

  private readonly section: string;
  private readonly sessions: SessionAppender | undefined;

  constructor(ctx: Context, options: PlanModeOptions & { sessions?: SessionAppender } = {}) {
    super(ctx);
    const section = options.section ?? DEFAULT_PLAN_GUIDANCE;
    if (typeof section !== "string" || section.trim() === "") {
      throw new TypeError("Plan mode guidance must be a non-empty string.");
    }
    this.section = section;
    this.sessions = options.sessions;
  }

  /** Current folded state. */
  status(session: Session): PlanModeState {
    return foldPlanMode(session.log.all());
  }

  /** Whether plan mode is in force now. */
  active(session: Session): boolean {
    return this.status(session).active;
  }

  /** Guidance text while plan mode is active, otherwise an empty string. */
  renderGuidance(session: Session): string {
    if (!this.active(session)) return "";
    return `## Plan mode\n${this.section}`;
  }

  /** Enter plan mode; already-active sessions are a no-op. */
  async enter(session: Session): Promise<PlanModeState> {
    return this.setActive(session, true);
  }

  /** Leave plan mode; already-inactive sessions are a no-op. */
  async exit(session: Session): Promise<PlanModeState> {
    return this.setActive(session, false);
  }

  /** Set the mode, appending a log event only on an actual change. */
  async setActive(session: Session, active: boolean): Promise<PlanModeState> {
    const state = this.status(session);
    if (state.active === active) return state;
    const data = { active };
    if (this.sessions) {
      await this.sessions.append(session, "plan/mode", data);
    } else {
      session.append("plan/mode", data);
    }
    this.ctx.emit("plan/changed", { sessionId: session.id, active });
    return { active, entered: state.entered || active };
  }
}

/**
 * `exit_plan_mode` presents the plan to the user through the interaction
 * service and leaves plan mode only when the answer approves it. A rejected
 * plan stays active and returns the user's feedback to the model.
 */
export function createExitPlanModeTool(
  service: PlanModeService,
  interaction: InteractionService,
): LegionTool {
  return {
    name: EXIT_PLAN_MODE_TOOL,
    description:
      "Use only in plan mode. Present your plan for the user's review and, on approval, leave plan mode. " +
      "The user may approve (carry out the plan from your next step) or keep planning; their feedback " +
      "comes back in the tool result, so revise and present again.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        plan: { type: "string", description: "Complete Markdown plan for the user to review." },
        title: { type: "string", description: "Optional short title; defaults to the first heading." },
      },
      required: ["plan"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const session = ctx?.session;
      if (!session) throw new Error("exit_plan_mode requires a session context.");
      const plan = requiredString(args, "plan");
      if (!service.active(session)) {
        throw new PlanModeError(
          "exit_plan_mode is only available while plan mode is active.",
          "PLAN_NOT_ACTIVE",
        );
      }
      if (!interaction.hasHandler()) {
        throw new PlanModeError(
          "Plan review requires a user interaction handler, but none is available.",
          "PLAN_NO_INTERACTION",
        );
      }
      const title = optionalString(args, "title") ?? planTitle(plan) ?? "Proposed plan";
      const answer = await interaction.ask(
        `Review the plan "${title}":\n\n${capText(plan, 20_000)}\n\nApprove this plan?`,
        ["Approve", "Keep planning"],
      );
      if (/^approve\b/iu.test(answer.trim())) {
        await service.exit(session);
        return {
          content:
            "Plan approved. Plan mode is off; carry out the approved plan from your next step.\n\n" +
            capText(plan, 20_000),
          summary: "Plan approved",
        };
      }
      return {
        content:
          "Plan not approved. Keep planning and revise the plan using the user's feedback, then present it again.\n\n" +
          `User feedback: ${answer.trim() || "(none)"}`,
        summary: "Plan kept",
      };
    },
  };
}
