import { randomBytes } from "node:crypto";
import path from "node:path";
import { HarnessError } from "../kernel/errors.js";
import type { WorktreeRecord } from "./types.js";

export const WORKTREE_ERROR_CODES = {
  invalidName: "WORKTREE_INVALID_NAME",
  invalidPath: "WORKTREE_INVALID_PATH",
  commandFailed: "WORKTREE_COMMAND_FAILED",
} as const;

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Parse `git worktree list --porcelain` output into records.
 *
 * Porcelain output is a sequence of blank-line-separated blocks, each with
 * `worktree <path>`, `HEAD <sha>`, an optional `branch refs/heads/<name>`, and
 * optional attribute lines such as `bare`, `detached`, `locked <reason>`, or
 * `prunable <reason>`.
 */
export function parseWorktreeList(output: string): WorktreeRecord[] {
  const records: WorktreeRecord[] = [];
  let current: Partial<WorktreeRecord> | undefined;
  const flush = (): void => {
    if (!current?.path) {
      current = undefined;
      return;
    }
    records.push({
      path: current.path,
      head: current.head ?? "",
      ...(current.branch === undefined ? {} : { branch: current.branch }),
      detached: Boolean(current.detached),
      bare: Boolean(current.bare),
      ...(current.locked === undefined ? {} : { locked: current.locked }),
      ...(current.prunable === undefined ? {} : { prunable: current.prunable }),
    });
    current = undefined;
  };

  for (const raw of output.split(/\r?\n/)) {
    if (!raw.trim()) {
      flush();
      continue;
    }
    current ??= {};
    const space = raw.indexOf(" ");
    const key = space === -1 ? raw : raw.slice(0, space);
    const value = space === -1 ? "" : raw.slice(space + 1);
    switch (key) {
      case "worktree":
        current.path = value;
        break;
      case "HEAD":
        current.head = value;
        break;
      case "branch":
        current.branch = value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;
        break;
      case "detached":
        current.detached = true;
        break;
      case "bare":
        current.bare = true;
        break;
      case "locked":
        current.locked = value || "locked";
        break;
      case "prunable":
        current.prunable = value || "prunable";
        break;
      default:
        break;
    }
  }
  flush();
  return records;
}

/** Validate a worktree / branch name: one path segment, 1-64 safe characters. */
export function validateWorktreeName(name: string): string {
  const trimmed = name.trim();
  if (!NAME_PATTERN.test(trimmed) || trimmed === "." || trimmed === "..") {
    throw new HarnessError(
      WORKTREE_ERROR_CODES.invalidName,
      `Invalid worktree name "${name}". Use letters, digits, dot, dash, or underscore (1-64 characters).`,
    );
  }
  return trimmed;
}

/**
 * Generate a branch and checkout name that can be traced back to the session
 * that created it: the prefix, the first eight hex digits of the first UUID in
 * the session id, a hyphen, and four random hex digits.
 */
export function generatedWorktreeName(prefix = "wt-", sessionId?: string): string {
  const uuid = sessionId ? UUID_PATTERN.exec(sessionId)?.[0] : undefined;
  const generated = uuid
    ? `${prefix}${uuid.slice(0, 8).toLowerCase()}-${randomBytes(2).toString("hex")}`
    : `${prefix}${randomBytes(4).toString("hex")}`;
  return validateWorktreeName(generated);
}

/** Default managed checkout directory: `<repository>/.worktrees/<name>`. */
export function worktreeDirectory(
  repositoryRoot: string,
  name: string,
  baseDirectory = ".worktrees",
): string {
  return path.join(repositoryRoot, baseDirectory, validateWorktreeName(name));
}

/** Validate the repository-relative directory that holds managed worktrees. */
export function validateBaseDirectory(baseDirectory: string): string {
  const trimmed = baseDirectory.trim();
  const normalized = path.normalize(trimmed);
  if (
    !trimmed ||
    path.isAbsolute(trimmed) ||
    normalized === "." ||
    normalized === ".." ||
    normalized.split(/[\\/]+/).includes("..")
  ) {
    throw new HarnessError(
      WORKTREE_ERROR_CODES.invalidPath,
      `Invalid worktree base directory "${baseDirectory}". It must be a repository-relative path.`,
    );
  }
  return normalized;
}
