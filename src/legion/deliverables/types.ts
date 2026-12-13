/**
 * Deliverable and workspace-change value types.
 *
 * A workspace snapshot is a read-only git tree of the working directory. Two
 * snapshots around a turn let the host describe exactly which files changed
 * without touching the repository index. Patch text is bounded so a large
 * binary or vendored file cannot flood the model context.
 *
 * @module legion/deliverables/types
 */

/** A read-only tree snapshot of one working directory. */
export interface WorkspaceSnapshot {
  /** Absolute working directory the snapshot was taken from. */
  cwd: string;
  /** Repository top-level directory; every diff path is relative to it. */
  root: string;
  /** Git tree object id holding the working-tree contents. */
  tree: string;
  /** Unix epoch milliseconds when the snapshot was taken. */
  createdAt: number;
}

/** One file changed between two snapshots. */
export interface WorkspaceChangedFile {
  /** Path relative to the repository root, slash-separated. */
  path: string;
  /** Path shown to the user, relative to the snapshot working directory. */
  display: string;
  /** Lines added; zero for a binary file. */
  added: number;
  /** Lines deleted; zero for a binary file. */
  deleted: number;
  /** Present when git reported the file as binary. */
  binary?: true;
}

/** Files changed between two snapshots. */
export interface WorkspaceChangesSummary {
  /** Working directory `display` paths are relative to. */
  cwd: string;
  /** Repository top-level directory. */
  root: string;
  /** Changed files in display order, capped by `maxFiles`. */
  files: WorkspaceChangedFile[];
  /** Complete changed-file count, including files omitted by the cap. */
  total: number;
  /** Lines added over every changed file. */
  added: number;
  /** Lines deleted over every changed file. */
  deleted: number;
  /** Tree ids compared for this summary. */
  snapshot: { before: string; after: string };
}

/** One unified-diff hunk with context lines. */
export interface WorkspaceDiffHunk {
  /** First line of the hunk in the before content, 1-based. */
  oldStart: number;
  /** Lines of the hunk taken from the before content. */
  oldLines: number;
  /** First line of the hunk in the after content, 1-based. */
  newStart: number;
  /** Lines of the hunk taken from the after content. */
  newLines: number;
  /** Hunk body lines, each prefixed with `+`, `-`, or a space. */
  lines: string[];
}

/** Comparison of one changed file between two snapshots. */
export type WorkspaceFileDiff =
  | {
      kind: "text";
      path: string;
      display: string;
      /** Whether the file existed at the before snapshot. */
      before: boolean;
      /** Whether the file existed at the after snapshot. */
      after: boolean;
      hunks: WorkspaceDiffHunk[];
    }
  | {
      kind: "binary";
      path: string;
      display: string;
    };

/** Settled result of one git command. */
export interface WorkspaceGitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** True when the runner capped stdout. */
  truncated?: boolean;
}

/** Options one git command runs under. */
export interface WorkspaceGitRunOptions {
  /** Extra environment entries; selectors such as `GIT_DIR` are scrubbed first. */
  env?: NodeJS.ProcessEnv;
  /** In-memory stdout cap for this command. */
  maxBytes?: number;
  /** Cancels the command. */
  signal?: AbortSignal;
}

/** Replaceable git runner; tests inject a fake. */
export type WorkspaceGitRunner = (
  args: readonly string[],
  cwd: string,
  options?: WorkspaceGitRunOptions,
) => Promise<WorkspaceGitResult>;

/** Options accepted by {@link WorkspaceChangesService}. */
export interface WorkspaceChangesOptions {
  /** Git executable; defaults to `git`. */
  git?: string;
  /** Replaceable runner, overriding `git`. */
  runner?: WorkspaceGitRunner;
  /** Deadline for one git command; defaults to 15 seconds. */
  timeoutMs?: number;
  /** Maximum files listed in a summary; defaults to 200. */
  maxFiles?: number;
  /** Maximum patch text returned, in bytes; defaults to 512 KiB. */
  maxPatchBytes?: number;
  /** Clock override used for snapshot timestamps. */
  now?: () => number;
}

/** Stable failure codes for workspace change capture. */
export type WorkspaceChangesErrorCode =
  | "CHANGES_GIT_UNAVAILABLE"
  | "CHANGES_GIT_FAILED"
  | "CHANGES_NOT_A_REPOSITORY"
  | "CHANGES_TIMEOUT"
  | "CHANGES_ABORTED"
  | "CHANGES_SNAPSHOT_MISMATCH";
