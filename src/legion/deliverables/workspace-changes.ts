/**
 * Git-backed workspace change capture.
 *
 * Snapshots stage the working tree into a private index and write a tree
 * object, so capturing never changes the repository's real index or commits.
 * Comparing two snapshots is a plain `git diff`, and patch output is bounded.
 *
 * @module legion/deliverables/workspace-changes
 */

import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { WorkspaceChangesError } from "./errors.js";
import { createDefaultWorkspaceGitRunner } from "./git.js";
import {
  normalizeRepositoryPath,
  parseWorkspaceDiffHunks,
  parseWorkspaceNumstat,
  workspaceDisplayPath,
} from "./parse.js";
import type {
  WorkspaceChangesOptions,
  WorkspaceChangesSummary,
  WorkspaceChangedFile,
  WorkspaceFileDiff,
  WorkspaceGitResult,
  WorkspaceGitRunner,
  WorkspaceSnapshot,
} from "./types.js";

const DEFAULT_MAX_FILES = 200;
const DEFAULT_MAX_PATCH_BYTES = 512 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

async function canonicalDirectory(value: string): Promise<string> {
  try {
    return await realpath(value);
  } catch {
    return path.resolve(value);
  }
}

function sameRoot(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
}

/**
 * Capture and compare working-tree changes without mutating the repository.
 */
export class WorkspaceChangesService extends Service {
  static provide = "workspaceChanges";

  private readonly runner: WorkspaceGitRunner;
  private readonly maxFiles: number;
  private readonly maxPatchBytes: number;
  private readonly maxOutputBytes: number;
  private readonly now: () => number;

  constructor(ctx: Context, options: WorkspaceChangesOptions = {}) {
    super(ctx);
    const runner =
      options.runner ??
      createDefaultWorkspaceGitRunner(
        options.git ?? "git",
        options.timeoutMs,
      );
    this.runner = runner;
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) {
      throw new TypeError("maxFiles must be a positive safe integer.");
    }
    this.maxFiles = maxFiles;
    const maxPatchBytes = options.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES;
    if (!Number.isSafeInteger(maxPatchBytes) || maxPatchBytes < 1) {
      throw new TypeError("maxPatchBytes must be a positive safe integer.");
    }
    this.maxPatchBytes = maxPatchBytes;
    this.maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES;
    this.now = options.now ?? Date.now;
  }

  private run(
    args: readonly string[],
    cwd: string,
    options: {
      env?: NodeJS.ProcessEnv;
      maxBytes?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<WorkspaceGitResult> {
    return this.runner(args, cwd, {
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  }

  private async must(
    args: readonly string[],
    cwd: string,
    command: string,
    options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
  ): Promise<WorkspaceGitResult> {
    const result = await this.run(args, cwd, {
      ...options,
      maxBytes: this.maxOutputBytes,
    });
    if (result.exitCode !== 0) {
      throw new WorkspaceChangesError(
        "CHANGES_GIT_FAILED",
        `${command} failed: ${result.stderr.trim() || `exit status ${result.exitCode}`}`,
      );
    }
    if (result.truncated) {
      throw new WorkspaceChangesError(
        "CHANGES_GIT_FAILED",
        `${command} produced more output than the configured limit.`,
      );
    }
    return result;
  }

  /**
   * Snapshot a working directory as a read-only tree.
   *
   * The repository's own index is never touched: a private `GIT_INDEX_FILE`
   * stages the full working tree, including untracked but not ignored files.
   */
  async snapshot(cwd: string, signal?: AbortSignal): Promise<WorkspaceSnapshot> {
    const resolvedCwd = await canonicalDirectory(cwd);
    const rootResult = await this.run(
      ["rev-parse", "--show-toplevel"],
      resolvedCwd,
      { signal },
    );
    if (rootResult.exitCode !== 0) {
      throw new WorkspaceChangesError(
        "CHANGES_NOT_A_REPOSITORY",
        `"${resolvedCwd}" is not inside a Git repository: ${rootResult.stderr.trim() || "no work tree"}`,
      );
    }
    const root = await canonicalDirectory(rootResult.stdout.trim());
    const scratch = await mkdtemp(path.join(os.tmpdir(), "ju6ix-changes-"));
    const index = path.join(scratch, "index");
    try {
      const env: NodeJS.ProcessEnv = { GIT_INDEX_FILE: index };
      await this.must(
        ["add", "-A", "--", "."],
        root,
        "git add -A",
        { env, signal },
      );
      const written = await this.must(
        ["write-tree"],
        root,
        "git write-tree",
        { env, signal },
      );
      const tree = written.stdout.trim();
      if (!/^[0-9a-fA-F]{40,64}$/.test(tree)) {
        throw new WorkspaceChangesError(
          "CHANGES_GIT_FAILED",
          `git write-tree returned an invalid tree id "${tree}".`,
        );
      }
      return {
        cwd: resolvedCwd,
        root,
        tree,
        createdAt: this.now(),
      };
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Summarize the files changed between two snapshots. */
  async compare(
    before: WorkspaceSnapshot,
    after: WorkspaceSnapshot,
    signal?: AbortSignal,
  ): Promise<WorkspaceChangesSummary> {
    if (!sameRoot(before.root, after.root)) {
      throw new WorkspaceChangesError(
        "CHANGES_SNAPSHOT_MISMATCH",
        "Workspace snapshots belong to different repositories.",
      );
    }
    const result = await this.must(
      [
        "diff",
        "--numstat",
        "--no-renames",
        "-z",
        before.tree,
        after.tree,
      ],
      before.root,
      "git diff --numstat",
      { signal },
    );
    const entries = parseWorkspaceNumstat(result.stdout);
    const files: WorkspaceChangedFile[] = entries.map((entry) => ({
      path: entry.path,
      display: workspaceDisplayPath(after.cwd, before.root, entry.path),
      added: entry.added,
      deleted: entry.deleted,
      ...(entry.binary ? { binary: true as const } : {}),
    }));
    files.sort((a, b) => (a.display < b.display ? -1 : a.display > b.display ? 1 : 0));
    const added = files.reduce((total, file) => total + file.added, 0);
    const deleted = files.reduce((total, file) => total + file.deleted, 0);
    return {
      cwd: after.cwd,
      root: before.root,
      files: files.slice(0, this.maxFiles),
      total: files.length,
      added,
      deleted,
      snapshot: { before: before.tree, after: after.tree },
    };
  }

  /** Snapshot now and summarize everything changed since `baseline`. */
  async changesSince(
    baseline: WorkspaceSnapshot,
    cwd = baseline.cwd,
    signal?: AbortSignal,
  ): Promise<{ after: WorkspaceSnapshot; summary: WorkspaceChangesSummary }> {
    const after = await this.snapshot(cwd, signal);
    const summary = await this.compare(baseline, after, signal);
    this.ctx.emit("deliverables/workspace-changes", { summary });
    return { after, summary };
  }

  /**
   * Unified diff between two snapshots, optionally for one repository path.
   * The result is bounded; a truncation marker is appended when the limit is hit.
   */
  async patch(
    before: WorkspaceSnapshot,
    after: WorkspaceSnapshot,
    filePath?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!sameRoot(before.root, after.root)) {
      throw new WorkspaceChangesError(
        "CHANGES_SNAPSHOT_MISMATCH",
        "Workspace snapshots belong to different repositories.",
      );
    }
    const args = [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-renames",
      "--unified=3",
      before.tree,
      after.tree,
    ];
    if (filePath !== undefined) {
      const normalized = normalizeRepositoryPath(filePath.trim());
      if (normalized.length === 0) {
        throw new WorkspaceChangesError(
          "CHANGES_GIT_FAILED",
          "A diff path must not be blank.",
        );
      }
      args.push("--", normalized);
    }
    const result = await this.run(args, before.root, {
      maxBytes: this.maxPatchBytes + 1,
      signal,
    });
    if (result.exitCode !== 0) {
      throw new WorkspaceChangesError(
        "CHANGES_GIT_FAILED",
        `git diff failed: ${result.stderr.trim() || `exit status ${result.exitCode}`}`,
      );
    }
    const complete = Buffer.byteLength(result.stdout, "utf8") <= this.maxPatchBytes;
    const text =
      complete && !result.truncated
        ? result.stdout
        : truncateUtf8(result.stdout, this.maxPatchBytes);
    return complete && !result.truncated
      ? text
      : `${text}\n... [diff truncated]`;
  }

  /** Parse one changed file's hunks from the snapshot comparison. */
  async fileDiff(
    before: WorkspaceSnapshot,
    after: WorkspaceSnapshot,
    filePath: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceFileDiff> {
    const normalized = normalizeRepositoryPath(filePath.trim());
    if (normalized.length === 0) {
      throw new WorkspaceChangesError(
        "CHANGES_GIT_FAILED",
        "A diff path must not be blank.",
      );
    }
    const [existedBefore, existedAfter] = await Promise.all([
      this.existsInTree(before, normalized, signal),
      this.existsInTree(after, normalized, signal),
    ]);
    const text = await this.patch(before, after, normalized, signal);
    const display = workspaceDisplayPath(
      after.cwd,
      before.root,
      normalized,
    );
    if (
      /^Binary files /m.test(text) ||
      /^GIT binary patch$/m.test(text)
    ) {
      return { kind: "binary", path: normalized, display };
    }
    return {
      kind: "text",
      path: normalized,
      display,
      before: existedBefore,
      after: existedAfter,
      hunks: parseWorkspaceDiffHunks(text),
    };
  }

  private async existsInTree(
    snapshot: WorkspaceSnapshot,
    filePath: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const result = await this.run(
      ["cat-file", "-e", `${snapshot.tree}:${filePath}`],
      snapshot.root,
      { maxBytes: 1024, signal },
    );
    return result.exitCode === 0;
  }
}
