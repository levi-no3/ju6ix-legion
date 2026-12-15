import { promises as fs } from "node:fs";
import path from "node:path";
import type { Tool, ToolApproval, ToolContext, ToolResult } from "../types.js";
import {
  asObject,
  capText,
  InputError,
  optionalBool,
  optionalInt,
  optionalString,
  rawString,
  requiredString,
  stringAllowEmpty,
} from "./input.js";
import { displayPath, resolveAccessPath } from "./paths.js";
import { decodeTextBuffer } from "./text.js";
import { SKIP_DIRS } from "./walk.js";

const MAX_FILE_BYTES = 20 * 1024 * 1024;

async function pathApproval(
  input: unknown,
  ctx: ToolContext,
  requiredForWrite: boolean,
): Promise<ToolApproval> {
  try {
    const args = asObject(input);
    const rawPath = optionalString(args, "path") || ".";
    const access = await resolveAccessPath(ctx.cwd, rawPath, {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    if (!requiredForWrite && !access.protected) return { required: false, scope: ctx.cwd };
    const directory = path.dirname(access.realPath);
    const shown = displayPath(ctx.cwd, access.realPath);
    return {
      required: true,
      force: access.protected,
      reason: access.protected ? `Protected credential path: ${shown}` : undefined,
      scope: directory,
      scopeLabel: `${displayPath(ctx.cwd, directory)}/*`,
    };
  } catch {
    return { required: false, scope: ctx.cwd };
  }
}

async function readTextFile(file: string): Promise<string> {
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error(`${file} is not a regular file.`);
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`File is too large (${stat.size} bytes). Maximum is ${MAX_FILE_BYTES} bytes.`);
  }
  const buffer = await fs.readFile(file);
  const decoded = decodeTextBuffer(buffer);
  if (!decoded) throw new Error("File appears to be binary.");
  return decoded.text;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) break;
    count++;
    index = found + needle.length;
  }
  return count;
}

export const readFileTool: Tool = {
  name: "read_file",
  description:
    "Read a text file. Returns line-numbered content. Use offset and limit for large files.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path, relative to the working directory or absolute." },
      offset: { type: "integer", minimum: 1, description: "1-based line number to start reading from." },
      limit: { type: "integer", minimum: 1, maximum: 2000, default: 400, description: "Maximum lines to read." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "path") || "file",
  approval: (input, ctx) => pathApproval(input, ctx, false),
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const access = await resolveAccessPath(ctx.cwd, requiredString(args, "path"), {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    const file = access.realPath;
    const text = await readTextFile(file);
    const lines = text.split(/\r?\n/);
    const offset = optionalInt(args, "offset", 1, 1, 10_000_000);
    const limit = optionalInt(args, "limit", 400, 1, 2000);

    if (text.length === 0) {
      return { content: "(empty file)", summary: "empty file" };
    }
    if (offset > lines.length) {
      throw new InputError(`File has ${lines.length} lines; offset ${offset} is past the end.`);
    }

    const end = Math.min(lines.length, offset - 1 + limit);
    const selected = lines.slice(offset - 1, end);
    const width = String(end).length < 4 ? 4 : String(end).length;
    let content = selected
      .map((line, index) => `${String(offset + index).padStart(width, " ")}| ${line}`)
      .join("\n");
    if (end < lines.length) {
      content += `\n... [${lines.length - end} more lines]`;
    }
    content = capText(content, 60_000);
    return {
      content,
      summary: `read ${selected.length} of ${lines.length} lines from ${displayPath(ctx.cwd, file)}`,
    };
  },
};

export const writeFileTool: Tool = {
  name: "write_file",
  description:
    "Create a file or replace its entire contents. Parent directories are created. Prefer edit_file for small changes to existing files.",
  requiresApproval: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path, relative to the working directory or absolute." },
      content: { type: "string", description: "The full new file contents." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "path") || "file",
  approvalDetails: (input) => {
    try {
      const args = asObject(input);
      const file = requiredString(args, "path");
      const content = stringAllowEmpty(args, "content");
      return `${file}\n\n${capText(content, 4000)}`;
    } catch {
      return rawString(input, "path") || "file";
    }
  },
  approval: (input, ctx) => pathApproval(input, ctx, true),
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const access = await resolveAccessPath(ctx.cwd, requiredString(args, "path"), {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    const file = access.realPath;
    const content = stringAllowEmpty(args, "content");
    const existed = await fs
      .stat(file)
      .then(() => true)
      .catch(() => false);
    const directory = path.dirname(file);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(file, content, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
    return {
      content: `${existed ? "Updated" : "Created"} ${displayPath(ctx.cwd, file)} (${bytes} bytes, ${lines} lines).`,
      summary: `${existed ? "updated" : "created"} ${displayPath(ctx.cwd, file)} (${bytes} bytes)`,
    };
  },
};

export const editFileTool: Tool = {
  name: "edit_file",
  description:
    "Replace an exact string in a text file. old_string must occur exactly once unless replace_all is true. Preserves the file's line endings.",
  requiresApproval: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path, relative to the working directory or absolute." },
      old_string: { type: "string", description: "Exact text to replace." },
      new_string: { type: "string", description: "Replacement text; may be empty to delete." },
      replace_all: { type: "boolean", default: false, description: "Replace every occurrence." },
    },
    required: ["path", "old_string", "new_string"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "path") || "file",
  approvalDetails: (input) => {
    try {
      const args = asObject(input);
      const file = requiredString(args, "path");
      const oldString = requiredString(args, "old_string");
      const newString = stringAllowEmpty(args, "new_string");
      return `${file}\n\n--- replace\n${capText(oldString, 1800)}\n\n+++ with\n${capText(newString, 1800)}`;
    } catch {
      return rawString(input, "path") || "file";
    }
  },
  approval: (input, ctx) => pathApproval(input, ctx, true),
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const access = await resolveAccessPath(ctx.cwd, requiredString(args, "path"), {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    const file = access.realPath;
    const oldString = requiredString(args, "old_string");
    const newString = stringAllowEmpty(args, "new_string");
    const replaceAll = optionalBool(args, "replace_all", false);
    const original = await readTextFile(file);

    const variants = [oldString, oldString.replace(/\r\n/g, "\n"), oldString.replace(/\r?\n/g, "\r\n")].filter(
      (value, index, all) => value.length > 0 && all.indexOf(value) === index,
    );

    let matched = "";
    let occurrences = 0;
    for (const variant of variants) {
      const count = countOccurrences(original, variant);
      if (count > 0) {
        matched = variant;
        occurrences = count;
        break;
      }
    }
    if (occurrences === 0) {
      throw new InputError(
        "old_string was not found. It must match the file exactly, including whitespace and indentation.",
      );
    }
    if (occurrences > 1 && !replaceAll) {
      throw new InputError(
        `old_string occurs ${occurrences} times. Add more surrounding context or set replace_all to true.`,
      );
    }

    const replacement = matched.includes("\r\n")
      ? newString.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n")
      : newString.replace(/\r\n/g, "\n");

    let updated: string;
    let replaced: number;
    if (replaceAll) {
      updated = original.split(matched).join(replacement);
      replaced = occurrences;
    } else {
      const index = original.indexOf(matched);
      updated = `${original.slice(0, index)}${replacement}${original.slice(index + matched.length)}`;
      replaced = 1;
    }

    await fs.writeFile(file, updated, "utf8");
    const lineCount = updated.length === 0 ? 0 : updated.split(/\r?\n/).length;
    return {
      content: `Replaced ${replaced} occurrence${replaced === 1 ? "" : "s"} in ${displayPath(ctx.cwd, file)}. The file now has ${lineCount} lines.`,
      summary: `edited ${displayPath(ctx.cwd, file)} (${replaced} replacement${replaced === 1 ? "" : "s"})`,
    };
  },
};

interface TreeLine {
  text: string;
  count: number;
}

async function buildTree(
  directory: string,
  prefix: string,
  depth: number,
  maxDepth: number,
  state: { count: number; truncated: boolean },
): Promise<TreeLine[]> {
  if (depth > maxDepth || state.count > 500) return [];
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return [{ text: `${prefix}(unreadable)`, count: 0 }];
  }
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const lines: TreeLine[] = [];
  for (const entry of entries) {
    if (state.count >= 500) {
      state.truncated = true;
      break;
    }
    if (entry.isSymbolicLink()) {
      lines.push({ text: `${prefix}${entry.name} (symlink)`, count: 0 });
      state.count++;
      continue;
    }
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) {
        lines.push({ text: `${prefix}${entry.name}/ (skipped)`, count: 1 });
        state.count++;
        continue;
      }
      lines.push({ text: `${prefix}${entry.name}/`, count: 1 });
      state.count++;
      if (depth < maxDepth) {
        lines.push(
          ...(await buildTree(path.join(directory, entry.name), `${prefix}  `, depth + 1, maxDepth, state)),
        );
      }
    } else if (entry.isFile()) {
      lines.push({ text: `${prefix}${entry.name}`, count: 1 });
      state.count++;
    }
  }
  return lines;
}

export const listDirTool: Tool = {
  name: "list_dir",
  description:
    "List files and directories up to a chosen depth. Heavy folders such as node_modules and .git are skipped.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", default: ".", description: "Directory to list." },
      depth: { type: "integer", minimum: 1, maximum: 6, default: 2, description: "Directory depth to show." },
    },
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "path") || ".",
  approval: (input, ctx) => pathApproval(input, ctx, false),
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const access = await resolveAccessPath(ctx.cwd, optionalString(args, "path") || ".", {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    const base = access.realPath;
    const depth = optionalInt(args, "depth", 2, 1, 6);
    const stat = await fs.stat(base);
    if (!stat.isDirectory()) throw new Error(`${displayPath(ctx.cwd, base)} is not a directory.`);

    const state = { count: 0, truncated: false };
    const lines = await buildTree(base, "", 1, depth, state);
    const heading = `${displayPath(ctx.cwd, base)}/`;
    let content = [heading, ...lines.map((line) => `  ${line.text}`)].join("\n");
    if (state.truncated) content += "\n... [truncated at 500 entries]";
    if (lines.length === 0) content = `${heading}\n  (empty directory)`;
    return {
      content,
      summary: `${state.count} entries in ${displayPath(ctx.cwd, base)}`,
    };
  },
};
