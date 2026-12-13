import { execFile } from "node:child_process";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import {
  WORKTREE_ERROR_CODES,
  generatedWorktreeName,
  parseWorktreeList,
  validateBaseDirectory,
  validateWorktreeName,
  worktreeDirectory,
} from "./parse.js";
import type {
  GitCommandResult,
  GitRunner,
  WorktreeAddOptions,
  WorktreeRecord,
  WorktreeRemoveOptions,
  WorktreeServiceOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 120_000;

/** Repository-local Git selectors that must not leak into a managed command. */
const GIT_SELECTOR_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_CEILING_DIRECTORIES",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_GRAFT_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_ATTR_SOURCE",
] as const;

function gitEnvironment(): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_SELECTOR_KEYS) delete copy[key];
  copy.GIT_TERMINAL_PROMPT = "0";
  copy.GIT_LFS_SKIP_SMUDGE = "1";
  copy.GIT_NO_LAZY_FETCH = "1";
  return copy;
}

/** Run `git` without a shell and resolve with its exit status instead of throwing. */
export function createDefaultGitRunner(timeoutMs = DEFAULT_TIMEOUT_MS): GitRunner {
  return (args, cwd) =>
    new Promise((resolve) => {
      execFile(
        "git",
        [...args],
        {
          cwd,
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
          env: gitEnvironment(),
        },
        (error, stdout, stderr) => {
          let exitCode = 0;
          if (error) {
            const code = (error as NodeJS.ErrnoException).code;
            exitCode = typeof code === "number" ? code : 1;
          }
          resolve({
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            exitCode,
          });
        },
      );
    });
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export class WorktreeService extends Service {
  static provide = "worktree";

  private readonly runner: GitRunner;
  private readonly baseDirectory: string;

  constructor(ctx: Context, options: WorktreeServiceOptions = {}) {
    super(ctx);
    this.runner = options.runner ?? createDefaultGitRunner(options.timeoutMs);
    this.baseDirectory = validateBaseDirectory(options.baseDirectory ?? ".worktrees");
  }

  private async git(args: readonly string[], cwd: string): Promise<GitCommandResult> {
    const result = await this.runner(args, cwd);
    if (result.exitCode !== 0) {
      throw new HarnessError(
        WORKTREE_ERROR_CODES.commandFailed,
        `git ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.trim() || "no error output"}`,
        { details: { args: [...args], cwd, exitCode: result.exitCode } },
      );
    }
    return result;
  }

  /** Canonical repository root containing `directory`. */
  async resolveRoot(directory: string): Promise<string> {
    const result = await this.git(["rev-parse", "--show-toplevel"], directory);
    const root = result.stdout.trim();
    if (!root) {
      throw new HarnessError(
        WORKTREE_ERROR_CODES.commandFailed,
        `Git did not report a repository root for "${directory}".`,
      );
    }
    return root;
  }

  async list(repository: string): Promise<WorktreeRecord[]> {
    const result = await this.git(["worktree", "list", "--porcelain"], repository);
    return parseWorktreeList(result.stdout);
  }

  /**
   * Create one worktree from a local revision (or HEAD) on a new branch.
   * The checkout directory defaults to `<repository>/.worktrees/<name>`.
   */
  async add(repository: string, options: WorktreeAddOptions = {}): Promise<WorktreeRecord> {
    const root = await this.resolveRoot(repository);
    const name = options.name
      ? validateWorktreeName(options.name)
      : generatedWorktreeName("wt-", options.sessionId);
    const target = options.path
      ? path.resolve(options.path)
      : path.resolve(worktreeDirectory(root, name, this.baseDirectory));

    if (samePath(target, path.resolve(root))) {
      throw new HarnessError(
        WORKTREE_ERROR_CODES.invalidPath,
        "A worktree cannot be created at the repository root.",
      );
    }

    const args = ["worktree", "add", "-b", name, target];
    if (options.from) args.push(options.from);
    await this.git(args, root);

    const created = (await this.list(root)).find((record) => samePath(record.path, target));
    return (
      created ?? {
        path: target,
        head: "",
        branch: name,
        detached: false,
        bare: false,
      }
    );
  }

  /** Remove one linked worktree. The main checkout is never removed. */
  async remove(
    repository: string,
    worktreePath: string,
    options: WorktreeRemoveOptions = {},
  ): Promise<void> {
    const root = await this.resolveRoot(repository);
    const target = path.resolve(worktreePath);
    if (samePath(target, path.resolve(root))) {
      throw new HarnessError(
        WORKTREE_ERROR_CODES.invalidPath,
        "Refusing to remove the main worktree.",
      );
    }
    await this.git(
      ["worktree", "remove", ...(options.force ? ["--force"] : []), target],
      root,
    );
  }

  /** Drop stale administrative entries for worktrees whose directories are gone. */
  async prune(repository: string): Promise<void> {
    await this.git(["worktree", "prune"], repository);
  }
}
