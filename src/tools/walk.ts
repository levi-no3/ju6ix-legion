import { promises as fs } from "node:fs";
import path from "node:path";

export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".cache",
  ".parcel-cache",
  ".turbo",
  ".idea",
  ".vscode",
  "vendor",
]);

export interface WalkOptions {
  maxFiles?: number;
  maxDepth?: number;
  signal?: AbortSignal;
}

export async function* walkFiles(root: string, options: WalkOptions = {}): AsyncGenerator<string> {
  const maxFiles = options.maxFiles ?? 20_000;
  const maxDepth = options.maxDepth ?? 20;
  const stack: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }];
  let count = 0;

  while (stack.length > 0) {
    if (options.signal?.aborted) return;
    const current = stack.pop();
    if (!current) break;

    let entries;
    try {
      entries = await fs.readdir(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current.directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (current.depth < maxDepth) {
          stack.push({ directory: fullPath, depth: current.depth + 1 });
        }
      } else if (entry.isFile()) {
        yield fullPath;
        count++;
        if (count >= maxFiles) return;
      }
    }
  }
}
