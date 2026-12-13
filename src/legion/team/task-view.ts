/** Pure task-view derivation shared by the task board and tools. */

import type { TeamState, TeamTaskSnapshot, TeamTaskView } from "./types.js";

/**
 * Whether two normalized file or directory prefixes overlap on path components.
 */
export function scopesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/**
 * Whether every current blocker of one task completed.
 */
export function taskReady(state: TeamState, task: TeamTaskSnapshot): boolean {
  return task.blockedBy.every(
    (id) => state.tasks.find((candidate) => candidate.id === id)?.status === "completed",
  );
}

/**
 * Derive one task view with saved owner identity, readiness, and advisory
 * write overlaps. Only pending and in-progress tasks warn about other
 * in-progress tasks.
 */
export function projectTaskView(state: TeamState, task: TeamTaskSnapshot): TeamTaskView {
  const warnings = new Set<string>();
  if (task.status === "pending" || task.status === "in_progress") {
    for (const other of state.tasks) {
      if (other.id === task.id || other.status !== "in_progress") continue;
      if (task.writeScopes.some((left) => other.writeScopes.some((right) => scopesOverlap(left, right)))) {
        warnings.add(`write scopes overlap with ${other.id}`);
      }
    }
  }
  return {
    id: task.id,
    revision: task.revision,
    subject: task.subject,
    description: task.description,
    status: task.status,
    blockedBy: [...task.blockedBy],
    writeScopes: [...task.writeScopes],
    ...(task.ownerId === undefined ? {} : { ownerId: task.ownerId }),
    ...(task.ownerName === undefined ? {} : { ownerName: task.ownerName }),
    ready: task.status === "pending" && taskReady(state, task),
    writeScopeWarnings: [...warnings],
  };
}
