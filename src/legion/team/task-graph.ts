/** Complete dependency validation for current Team task snapshots. */

import { TEAM_ERROR_CODES, TeamError } from "./errors.js";
import type { TeamTaskId } from "../kernel/brand.js";
import type { TeamTaskSnapshot } from "./types.js";

/** Task dependency relation rejected by the shared graph validator. */
export type TeamTaskGraphViolation = "missing" | "duplicate" | "cycle";

const VIOLATION_CODES = {
  missing: TEAM_ERROR_CODES.taskNotFound,
  duplicate: TEAM_ERROR_CODES.invalidArgument,
  cycle: TEAM_ERROR_CODES.dependencyCycle,
} as const;

export class TeamTaskGraphError extends TeamError {
  constructor(
    message: string,
    readonly violation: TeamTaskGraphViolation,
  ) {
    super(message, VIOLATION_CODES[violation]);
  }
}

/**
 * Validate the complete active task graph after replacing one candidate snapshot.
 * @param current - current task snapshots before the candidate change.
 * @param candidate - new or next-revision task snapshot.
 * @throws {TeamTaskGraphError} when a blocker is missing, duplicated,
 *   self-referential, or part of a cycle.
 */
export function assertTaskGraphCandidate(
  current: readonly TeamTaskSnapshot[],
  candidate: TeamTaskSnapshot,
): void {
  const tasks = new Map<TeamTaskId, TeamTaskSnapshot>(current.map((task) => [task.id, task]));
  tasks.set(candidate.id, candidate);

  for (const task of tasks.values()) {
    if (task.status === "deleted") continue;
    const seen = new Set<TeamTaskId>();
    for (const blockerId of task.blockedBy) {
      if (blockerId === task.id) {
        throw new TeamTaskGraphError(`team task "${task.id}" cannot block itself`, "cycle");
      }
      if (seen.has(blockerId)) {
        throw new TeamTaskGraphError(
          `team task "${task.id}" repeats blocker "${blockerId}"`,
          "duplicate",
        );
      }
      const blocker = tasks.get(blockerId);
      if (blocker === undefined || blocker.status === "deleted") {
        throw new TeamTaskGraphError(
          `blocker task "${blockerId}" for "${task.id}" is missing or deleted`,
          "missing",
        );
      }
      seen.add(blockerId);
    }
  }

  const visiting = new Set<TeamTaskId>();
  const visited = new Set<TeamTaskId>();
  const visit = (id: TeamTaskId): void => {
    if (visiting.has(id)) {
      throw new TeamTaskGraphError(`task dependency cycle includes "${id}"`, "cycle");
    }
    if (visited.has(id)) return;
    const task = tasks.get(id);
    if (task === undefined || task.status === "deleted") return;
    visiting.add(id);
    for (const blockerId of task.blockedBy) visit(blockerId);
    visiting.delete(id);
    visited.add(id);
  };
  for (const task of tasks.values()) visit(task.id);
}
