export interface WorktreeRecord {
  /** Absolute checkout directory reported by Git. */
  path: string;
  /** Commit object name currently checked out. */
  head: string;
  /** Short branch name when the worktree is not detached. */
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked?: string;
  prunable?: string;
}

export interface WorktreeAddOptions {
  /** New branch name, also used for the checkout directory when `path` is omitted. */
  name?: string;
  /** Local revision to resolve before creation. Defaults to Git's current HEAD. */
  from?: string;
  /** Explicit absolute checkout directory. Defaults to `<repository>/.worktrees/<name>`. */
  path?: string;
  /** Optional session id used to derive a memorable generated name. */
  sessionId?: string;
}

export interface WorktreeRemoveOptions {
  /** Remove even when the worktree contains modified or untracked files. */
  force?: boolean;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type GitRunner = (args: readonly string[], cwd: string) => Promise<GitCommandResult>;

export interface WorktreeServiceOptions {
  /** Replaceable Git runner (tests inject a fake). */
  runner?: GitRunner;
  /** Deadline for one Git command, in milliseconds. */
  timeoutMs?: number;
  /** Repository-relative directory that holds managed worktrees. */
  baseDirectory?: string;
}
