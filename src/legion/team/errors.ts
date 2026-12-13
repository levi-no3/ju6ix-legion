/** Stable Agent Team error codes and one typed failure. */

export const TEAM_ERROR_CODES = {
  disabled: "TEAM_DISABLED",
  invalidArgument: "TEAM_INVALID_ARGUMENT",
  invalidWriteScope: "TEAM_INVALID_WRITE_SCOPE",
  taskNotFound: "TEAM_TASK_NOT_FOUND",
  staleRevision: "TEAM_TASK_STALE_REVISION",
  taskDeleted: "TEAM_TASK_DELETED",
  unauthorized: "TEAM_TASK_UNAUTHORIZED",
  alreadyClaimed: "TEAM_TASK_ALREADY_CLAIMED",
  blocked: "TEAM_TASK_BLOCKED",
  invalidTransition: "TEAM_TASK_INVALID_TRANSITION",
  hasDependents: "TEAM_TASK_HAS_DEPENDENTS",
  dependencyCycle: "TEAM_TASK_DEPENDENCY_CYCLE",
  limit: "TEAM_TASK_LIMIT",
  leadRequired: "TEAM_LEAD_REQUIRED",
} as const;

export type TeamErrorCode = (typeof TEAM_ERROR_CODES)[keyof typeof TEAM_ERROR_CODES];

export class TeamError extends Error {
  override readonly name = "TeamError";

  constructor(
    message: string,
    readonly code: TeamErrorCode,
  ) {
    super(message);
  }
}
