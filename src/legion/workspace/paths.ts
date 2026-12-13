/**
 * Path canonicalization for workspace identity.
 *
 * Workspace paths are stored as `fs.realpath` output, so trailing slashes,
 * `..` segments and symlinks are resolved. Uniqueness is string equality of
 * canonical paths: a symlink pointing at an existing workspace collides.
 *
 * @module legion/workspace/paths
 */

import { realpath } from "node:fs/promises";
import { posix, win32 } from "node:path";

/**
 * Check whether a path names one fixed host location without process cwd or
 * current-drive resolution.
 */
export function fullyQualifiedWorkspacePath(
  value: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") return posix.isAbsolute(value);
  const root = win32.parse(value).root;
  return win32.isAbsolute(value) && root !== "\\" && root !== "/";
}

/**
 * Derive a non-empty default title from a canonical path: the final segment,
 * or the complete root spelling for a filesystem root.
 */
export function defaultWorkspaceTitle(
  value: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const pathApi = platform === "win32" ? win32 : posix;
  return pathApi.basename(value) || pathApi.parse(value).root;
}

/**
 * Canonicalize a fully qualified directory path via `fs.realpath`.
 * Relative paths reject before `realpath` can resolve them from the process
 * cwd or current Windows drive. A missing directory rejects with the original
 * `ENOENT`.
 */
export async function realpathNormalize(value: string): Promise<string> {
  if (typeof value !== "string" || !fullyQualifiedWorkspacePath(value)) {
    throw new TypeError(`Workspace path is not fully qualified: '${String(value)}'`);
  }
  return realpath(value);
}
