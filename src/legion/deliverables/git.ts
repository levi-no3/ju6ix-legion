/**
 * Default git runner for workspace change capture.
 *
 * Commands never use a shell; repository-local selectors in the ambient
 * environment are scrubbed so an enclosing repository cannot leak into a
 * snapshot. Caller-supplied entries (notably `GIT_INDEX_FILE`) are applied
 * after scrubbing.
 *
 * @module legion/deliverables/git
 */

import { execFile } from "node:child_process";
import { WorkspaceChangesError } from "./errors.js";
import type {
  WorkspaceGitResult,
  WorkspaceGitRunOptions,
  WorkspaceGitRunner,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

/** Repository-local selectors that must not leak into a captured command. */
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

/** Build the ambient git environment with selectors removed and extras applied. */
export function workspaceGitEnvironment(
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_SELECTOR_KEYS) delete copy[key];
  copy.GIT_TERMINAL_PROMPT = "0";
  copy.GIT_LFS_SKIP_SMUDGE = "1";
  copy.GIT_NO_LAZY_FETCH = "1";
  return { ...copy, ...extra };
}

/**
 * Create the default git runner.
 *
 * A missing executable, timeout, or abort rejects with a typed error; a
 * nonzero exit status is returned so callers can treat it as a result.
 */
export function createDefaultWorkspaceGitRunner(
  executable = "git",
  timeoutMs = DEFAULT_TIMEOUT_MS,
): WorkspaceGitRunner {
  return (args, cwd, options: WorkspaceGitRunOptions = {}) =>
    new Promise<WorkspaceGitResult>((resolve, reject) => {
      const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
      execFile(
        executable,
        [...args],
        {
          cwd,
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: Math.max(1024 * 1024, maxBytes * 2),
          env: workspaceGitEnvironment(options.env),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
        (error, stdout, stderr) => {
          const text = String(stdout ?? "");
          const errorText = String(stderr ?? "");
          if (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "ENOENT") {
              reject(
                new WorkspaceChangesError(
                  "CHANGES_GIT_UNAVAILABLE",
                  `Git executable "${executable}" was not found.`,
                  { cause: error },
                ),
              );
              return;
            }
            if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
              resolve({
                stdout: text,
                stderr: errorText,
                exitCode: 0,
                truncated: true,
              });
              return;
            }
            if ((error as { killed?: boolean }).killed) {
              if (options.signal?.aborted || error.name === "AbortError") {
                reject(
                  new WorkspaceChangesError(
                    "CHANGES_ABORTED",
                    `git ${args[0] ?? ""} was aborted.`,
                    { cause: error },
                  ),
                );
                return;
              }
              reject(
                new WorkspaceChangesError(
                  "CHANGES_TIMEOUT",
                  `git ${args[0] ?? ""} timed out after ${timeoutMs}ms.`,
                  { cause: error },
                ),
              );
              return;
            }
            if (error.name === "AbortError") {
              reject(
                new WorkspaceChangesError(
                  "CHANGES_ABORTED",
                  `git ${args[0] ?? ""} was aborted.`,
                  { cause: error },
                ),
              );
              return;
            }
            if (typeof code === "number") {
              // A nonzero exit is a settled result; callers decide what it means.
              resolve({
                stdout: text,
                stderr: errorText,
                exitCode: code,
              });
              return;
            }
            reject(
              new WorkspaceChangesError(
                "CHANGES_GIT_FAILED",
                `git ${args[0] ?? ""} could not run: ${error.message}`,
                { cause: error },
              ),
            );
            return;
          }
          resolve({
            stdout: text,
            stderr: errorText,
            exitCode: 0,
          });
        },
      );
    });
}
