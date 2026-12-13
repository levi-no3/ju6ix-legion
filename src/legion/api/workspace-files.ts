/**
 * Workspace file controller: bounded reads, directory listings, and search.
 *
 * Every address is resolved against the workspace root and re-checked after
 * symlink resolution so a requested path can never escape the root.
 *
 * @module legion/api/workspace-files
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { WorkspaceService } from "../workspace/service.js";
import { apiBadRequest, apiNotFound } from "./errors.js";
import type { ApiContribution, ApiRoute } from "./types.js";

const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_PAGE_LINES = 2000;
const MAX_PAGE_LINES = 5000;
const MAX_ENTRIES = 500;
const MAX_MATCHES = 100;
const SEARCH_SKIP = new Set([".git", "node_modules", "dist", ".next", "__pycache__"]);

export interface WorkspaceFilesControllerOptions {
  workspaces: WorkspaceService;
  /** Largest text read; defaults to 1 MiB. */
  maxReadBytes?: number;
}

interface FileEntry {
  name: string;
  path: string;
  type: "file" | "directory" | "other";
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function entryType(dirent: { isFile(): boolean; isDirectory(): boolean }): FileEntry["type"] {
  return dirent.isFile() ? "file" : dirent.isDirectory() ? "directory" : "other";
}

/**
 * The `workspaceFiles` HTTP controller.
 */
export class WorkspaceFilesController {
  private readonly workspaces: WorkspaceService;
  private readonly maxReadBytes: number;

  constructor(options: WorkspaceFilesControllerOptions) {
    this.workspaces = options.workspaces;
    const maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_BYTES;
    if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes < 1) {
      throw new TypeError("maxReadBytes must be a positive safe integer.");
    }
    this.maxReadBytes = maxReadBytes;
  }

  contribution(): ApiContribution {
    return { routes: this.routes() };
  }

  routes(): ApiRoute[] {
    return [
      {
        method: "GET",
        path: "/api/workspaces/:workspaceId/files",
        access: {
          action: "workspace-files/read",
          resources: (context) => [{ kind: "workspace", id: context.params.workspaceId }],
        },
        handler: (context) =>
          this.list(context.params.workspaceId, context.searchParams.get("path") ?? "."),
      },
      {
        method: "GET",
        path: "/api/workspaces/:workspaceId/file",
        access: {
          action: "workspace-files/read",
          resources: (context) => [{ kind: "workspace", id: context.params.workspaceId }],
        },
        handler: (context) =>
          this.read(context.params.workspaceId, context.searchParams),
      },
      {
        method: "GET",
        path: "/api/workspaces/:workspaceId/stat",
        access: {
          action: "workspace-files/read",
          resources: (context) => [{ kind: "workspace", id: context.params.workspaceId }],
        },
        handler: async (context) => {
          const requested = context.searchParams.get("path");
          if (requested === null) throw apiBadRequest('"path" is required.', "FILE_PATH_REQUIRED");
          const root = await this.root(context.params.workspaceId);
          const resolved = await this.resolve(root, requested);
          return this.stat(root, resolved);
        },
      },
      {
        method: "GET",
        path: "/api/workspaces/:workspaceId/search",
        access: {
          action: "workspace-files/read",
          resources: (context) => [{ kind: "workspace", id: context.params.workspaceId }],
        },
        handler: (context) => {
          const query = context.searchParams.get("q");
          if (query === null || query.trim() === "") {
            throw apiBadRequest('"q" is required.', "SEARCH_QUERY_REQUIRED");
          }
          return this.search(context.params.workspaceId, query.trim());
        },
      },
    ];
  }

  private async root(workspaceId: string): Promise<string> {
    const workspace = await this.workspaces.get(workspaceId);
    try {
      return await fs.realpath(workspace.path);
    } catch {
      throw apiNotFound(`Workspace directory "${workspace.path}" is unavailable.`, "WORKSPACE_MISSING_DIR");
    }
  }

  private async resolve(root: string, requested: string): Promise<string> {
    const candidate = path.isAbsolute(requested)
      ? path.resolve(requested)
      : path.resolve(root, requested);
    let resolved: string;
    try {
      resolved = await fs.realpath(candidate);
    } catch {
      throw apiNotFound(`File "${requested}" was not found.`, "FILE_NOT_FOUND");
    }
    if (!isInside(root, resolved)) {
      throw apiBadRequest(`Path "${requested}" escapes the workspace root.`, "FILE_OUTSIDE_WORKSPACE");
    }
    return resolved;
  }

  private async list(workspaceId: string, requested: string): Promise<unknown> {
    const root = await this.root(workspaceId);
    const directory = await this.resolve(root, requested);
    const info = await fs.stat(directory);
    if (!info.isDirectory()) {
      throw apiBadRequest(`"${requested}" is not a directory.`, "FILE_NOT_DIRECTORY");
    }
    const dirents = await fs.readdir(directory, { withFileTypes: true });
    dirents.sort((left, right) => {
      if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    const truncated = dirents.length > MAX_ENTRIES;
    const entries: FileEntry[] = dirents.slice(0, MAX_ENTRIES).map((dirent) => ({
      name: dirent.name,
      path: path.relative(root, path.join(directory, dirent.name)).split(path.sep).join("/"),
      type: entryType(dirent),
    }));
    return {
      path: path.relative(root, directory).split(path.sep).join("/") || ".",
      entries,
      truncated,
    };
  }

  private async stat(root: string, resolved: string): Promise<unknown> {
    const info = await fs.stat(resolved);
    return {
      path: path.relative(root, resolved).split(path.sep).join("/") || ".",
      type: info.isFile() ? "file" : info.isDirectory() ? "directory" : "other",
      size: info.size,
      mtimeMs: info.mtimeMs,
    };
  }

  private async read(workspaceId: string, search: URLSearchParams): Promise<unknown> {
    const requested = search.get("path");
    if (requested === null) throw apiBadRequest('"path" is required.', "FILE_PATH_REQUIRED");
    const root = await this.root(workspaceId);
    const resolved = await this.resolve(root, requested);
    const info = await fs.stat(resolved);
    if (!info.isFile()) throw apiBadRequest(`"${requested}" is not a file.`, "FILE_NOT_REGULAR");

    const handle = await fs.open(resolved, "r");
    let bytes: Buffer;
    let truncated = false;
    try {
      const capacity = Math.min(info.size, this.maxReadBytes + 1);
      bytes = Buffer.alloc(capacity);
      const { bytesRead } = await handle.read(bytes, 0, capacity, 0);
      bytes = bytes.subarray(0, bytesRead);
      truncated = info.size > this.maxReadBytes;
      if (truncated) bytes = bytes.subarray(0, this.maxReadBytes);
    } finally {
      await handle.close();
    }
    if (bytes.includes(0)) {
      throw apiBadRequest(`"${requested}" is not a UTF-8 text file.`, "FILE_BINARY");
    }
    const text = bytes.toString("utf8");
    const allLines = text.split(/\r?\n/);
    const offset = this.boundedInteger(search.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = this.boundedInteger(search.get("limit"), DEFAULT_PAGE_LINES, 1, MAX_PAGE_LINES);
    const page = allLines.slice(offset, offset + limit);
    const eof = !truncated && offset + page.length >= allLines.length;
    return {
      path: path.relative(root, resolved).split(path.sep).join("/"),
      size: info.size,
      offset,
      lines: page.length,
      text: page.join("\n"),
      truncated,
      eof,
    };
  }

  private boundedInteger(
    raw: string | null,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number {
    if (raw === null || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw apiBadRequest(`Numeric query value "${raw}" is outside ${minimum}..${maximum}.`);
    }
    return value;
  }

  private async search(workspaceId: string, query: string): Promise<unknown> {
    const root = await this.root(workspaceId);
    const matches: FileEntry[] = [];
    let visited = 0;
    const lower = query.toLowerCase();

    const walk = async (directory: string, depth: number): Promise<void> => {
      if (matches.length >= MAX_MATCHES || depth > 12) return;
      let dirents;
      try {
        dirents = await fs.readdir(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (matches.length >= MAX_MATCHES) return;
        visited += 1;
        if (visited > 20_000) return;
        if (dirent.isDirectory() && SEARCH_SKIP.has(dirent.name)) continue;
        const full = path.join(directory, dirent.name);
        const relative = path.relative(root, full).split(path.sep).join("/");
        if (
          dirent.name.toLowerCase().includes(lower) ||
          relative.toLowerCase().includes(lower)
        ) {
          matches.push({ name: dirent.name, path: relative, type: entryType(dirent) });
        }
        if (dirent.isDirectory()) await walk(full, depth + 1);
      }
    };

    await walk(root, 0);
    return { matches, truncated: matches.length >= MAX_MATCHES };
  }
}
