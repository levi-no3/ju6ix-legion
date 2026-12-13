/**
 * Pure parsing helpers for workspace change capture.
 *
 * @module legion/deliverables/parse
 */

import path from "node:path";
import type { WorkspaceDiffHunk } from "./types.js";

/** One parsed `git diff --numstat` record. */
export interface WorkspaceNumstatEntry {
  path: string;
  added: number;
  deleted: number;
  binary: boolean;
}

/** Normalize a repository-relative path to slash separators. */
export function normalizeRepositoryPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Render a repository path relative to the user's working directory. */
export function workspaceDisplayPath(
  cwd: string,
  root: string,
  filePath: string,
): string {
  const absolute = path.resolve(root, normalizeRepositoryPath(filePath));
  let relative = path.relative(path.resolve(cwd), absolute);
  if (relative.length === 0) relative = path.basename(absolute);
  return relative.split(path.sep).join("/");
}

/**
 * Parse NUL-delimited `git diff --numstat --no-renames` output.
 *
 * Binary records report `-` for both counts and yield zero line totals.
 */
export function parseWorkspaceNumstat(stdout: string): WorkspaceNumstatEntry[] {
  const entries: WorkspaceNumstatEntry[] = [];
  for (const record of stdout.split("\0")) {
    if (record.length === 0) continue;
    const first = record.indexOf("\t");
    const second = first < 0 ? -1 : record.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const addedText = record.slice(0, first);
    const deletedText = record.slice(first + 1, second);
    const filePath = normalizeRepositoryPath(record.slice(second + 1));
    if (filePath.length === 0) continue;
    const binary = addedText === "-" || deletedText === "-";
    const added = binary ? 0 : Number(addedText);
    const deleted = binary ? 0 : Number(deletedText);
    entries.push({
      path: filePath,
      added: Number.isSafeInteger(added) && added >= 0 ? added : 0,
      deleted: Number.isSafeInteger(deleted) && deleted >= 0 ? deleted : 0,
      binary,
    });
  }
  return entries;
}

/**
 * Parse unified-diff hunks, keeping each body line's `+`, `-`, or space
 * prefix. File headers end an open hunk; a trailing newline adds no line.
 */
export function parseWorkspaceDiffHunks(text: string): WorkspaceDiffHunk[] {
  const hunks: WorkspaceDiffHunk[] = [];
  let current: WorkspaceDiffHunk | undefined;
  for (const line of text.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (current === undefined) continue;
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      current = undefined;
      continue;
    }
    if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) {
      current.lines.push(line);
      continue;
    }
    if (line.startsWith("\\")) {
      current.lines.push(line);
      continue;
    }
    if (line.length === 0) continue;
    current = undefined;
  }
  return hunks;
}
