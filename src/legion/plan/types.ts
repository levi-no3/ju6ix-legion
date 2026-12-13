/**
 * Plan-mode types.
 *
 * Plan mode is per-session collaboration state: while active, the agent should
 * investigate and design rather than mutate, then present a finished plan for
 * human review. The state is persisted only as `plan/mode` session events, so
 * resume and fork restore it from the log.
 *
 * @module legion/plan/types
 */

/** Folded plan state of one session. */
export interface PlanModeState {
  /** Whether plan mode is in force now. */
  active: boolean;
  /** Whether this session has ever entered plan mode. */
  entered: boolean;
}

export type PlanModeErrorCode = "PLAN_NOT_ACTIVE" | "PLAN_NO_INTERACTION";

export class PlanModeError extends Error {
  override readonly name = "PlanModeError";

  constructor(
    message: string,
    readonly code: PlanModeErrorCode,
  ) {
    super(message);
  }
}

/** Deployment-owned plan guidance. */
export interface PlanModeOptions {
  /** Guidance rendered while plan mode is active. */
  section?: string;
}

export const DEFAULT_PLAN_GUIDANCE =
  "Plan mode is active. Do not create, edit, delete, or move files, and do not run commands that change state. " +
  "Investigate the codebase, resolve ambiguities, and design a concrete implementation plan. " +
  "When the plan is ready, call exit_plan_mode with the complete plan for the user's review. " +
  "If the user keeps planning, incorporate their feedback and present again.";
