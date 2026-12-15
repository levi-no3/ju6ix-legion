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
} from "./input.js";
import { compileGlobs } from "./glob.js";
import { displayPath, resolveAccessPath, toPosixPath } from "./paths.js";
import { decodeTextBuffer } from "./text.js";
import { walkFiles } from "./walk.js";

const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;

async function searchPathApproval(input: unknown, ctx: ToolContext): Promise<ToolApproval> {
  try {
    const args = asObject(input);
    const rawPath = optionalString(args, "path") || ".";
    const access = await resolveAccessPath(ctx.cwd, rawPath, {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    if (!access.protected) return { required: false, scope: ctx.cwd };
    const directory = path.dirname(access.realPath);
    return {
      required: true,
      force: true,
      reason: `Protected credential path: ${displayPath(ctx.cwd, access.realPath)}`,
      scope: directory,
      scopeLabel: `${displayPath(ctx.cwd, directory)}/*`,
    };
  } catch {
    return { required: false, scope: ctx.cwd };
  }
}

export const globTool: Tool = {
  name: "glob",
  description:
    "Find files by glob pattern, for example src/**/*.ts. Use ** to match any number of directories. Braces such as *.{ts,tsx} are supported. Heavy folders are skipped.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern. Matched against paths relative to the search directory." },
      path: { type: "string", default: ".", description: "Directory to search from." },
      max_results: { type: "integer", minimum: 1, maximum: 1000, default: 200 },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "pattern") || "files",
  approval: (input, ctx) => searchPathApproval(input, ctx),
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const pattern = requiredString(args, "pattern");
    const access = await resolveAccessPath(ctx.cwd, optionalString(args, "path") || ".", {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    const base = access.realPath;
    const maxResults = optionalInt(args, "max_results", 200, 1, 1000);
    const stat = await fs.stat(base);
    if (!stat.isDirectory()) throw new Error(`${displayPath(ctx.cwd, base)} is not a directory.`);

    const matchers = compileGlobs(pattern);
    const matches: string[] = [];
    let truncated = false;

    for await (const file of walkFiles(base, { signal: ctx.signal, maxFiles: 50_000 })) {
      const relative = toPosixPath(path.relative(base, file));
      const basename = relative.slice(relative.lastIndexOf("/") + 1);
      const matched = matchers.some((matcher) =>
        matcher.regex.test(matcher.basenameOnly ? basename : relative),
      );
      if (!matched) continue;
      matches.push(displayPath(ctx.cwd, file));
      if (matches.length >= maxResults) {
        truncated = true;
        break;
      }
    }

    matches.sort((a, b) => a.localeCompare(b));
    if (matches.length === 0) {
      return { content: `No files matched ${pattern}.`, summary: "0 files" };
    }
    let content = matches.join("\n");
    if (truncated) content += `\n... [showing first ${matches.length} matches]`;
    return { content, summary: `${matches.length} files${truncated ? "+" : ""}` };
  },
};

type SearchText =
  | { text: string }
  | { binary: true }
  | { unreadable: true };

async function readSearchableText(file: string): Promise<SearchText> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) return { unreadable: true };
    const buffer = await fs.readFile(file);
    const decoded = decodeTextBuffer(buffer);
    if (!decoded) return { binary: true };
    return { text: decoded.text };
  } catch {
    return { unreadable: true };
  }
}

export const grepTool: Tool = {
  name: "grep",
  description:
    "Search file contents with a JavaScript regular expression. Returns path:line matches. Optionally filter files with a glob include pattern. Heavy folders are skipped.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "JavaScript regular expression to match against each line." },
      path: { type: "string", default: ".", description: "File or directory to search." },
      include: { type: "string", description: "Optional glob filter for file names or relative paths, e.g. *.ts." },
      ignore_case: { type: "boolean", default: false },
      context: { type: "integer", minimum: 0, maximum: 5, default: 0, description: "Lines before and after each match." },
      max_results: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "pattern") || "search",
  approval: (input, ctx) => searchPathApproval(input, ctx),
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const pattern = requiredString(args, "pattern");
    const access = await resolveAccessPath(ctx.cwd, optionalString(args, "path") || ".", {
      allowOutsideRoots: ctx.allowOutsideRoots,
      allowEntirePc: ctx.allowEntirePc,
    });
    const base = access.realPath;
    const include = optionalString(args, "include");
    const ignoreCase = optionalBool(args, "ignore_case", false);
    const contextLines = optionalInt(args, "context", 0, 0, 5);
    const maxResults = optionalInt(args, "max_results", 100, 1, 1000);

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, ignoreCase ? "i" : "");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new InputError(`Invalid regular expression: ${message}`);
    }

    const includeMatchers = include ? compileGlobs(include) : null;
    const stat = await fs.stat(base);

    const files: string[] = [];
    if (stat.isFile()) {
      files.push(base);
    } else if (stat.isDirectory()) {
      for await (const file of walkFiles(base, { signal: ctx.signal, maxFiles: 50_000 })) {
        files.push(file);
        if (files.length >= 50_000) break;
      }
    } else {
      throw new Error(`${displayPath(ctx.cwd, base)} is not a file or directory.`);
    }

    const output: string[] = [];
    let matches = 0;
    let filesWithMatches = 0;
    let skippedBinary = 0;
    let skippedUnreadable = 0;
    let truncated = false;

    searchLoop: for (const file of files) {
      if (ctx.signal.aborted) break;
      const relative = stat.isFile() ? path.basename(file) : toPosixPath(path.relative(base, file));
      const basename = relative.slice(relative.lastIndexOf("/") + 1);
      if (
        includeMatchers &&
        !includeMatchers.some((matcher) => matcher.regex.test(matcher.basenameOnly ? basename : relative))
      ) {
        continue;
      }

      const read = await readSearchableText(file);
      if ("binary" in read) {
        skippedBinary++;
        continue;
      }
      if ("unreadable" in read) {
        skippedUnreadable++;
        continue;
      }
      const lines = read.text.split(/\r?\n/);
      const shownPath = displayPath(ctx.cwd, file);
      let fileMatched = false;

      for (let index = 0; index < lines.length; index++) {
        if (!regex.test(lines[index])) continue;
        matches++;
        fileMatched = true;
        const start = Math.max(0, index - contextLines);
        const end = Math.min(lines.length, index + contextLines + 1);
        for (let cursor = start; cursor < end; cursor++) {
          const marker = cursor === index ? ":" : "-";
          const line = lines[cursor].slice(0, 500);
          output.push(`${shownPath}${marker}${cursor + 1}${marker} ${line}`);
        }
        if (matches >= maxResults || output.length >= 500) {
          truncated = true;
          break searchLoop;
        }
      }
      if (fileMatched) filesWithMatches++;
    }

    const skippedNote = [
      skippedBinary > 0 ? `${skippedBinary} binary` : "",
      skippedUnreadable > 0 ? `${skippedUnreadable} unreadable` : "",
    ]
      .filter(Boolean)
      .join(", ");

    if (matches === 0) {
      return {
        content: `No matches for /${pattern}/${skippedNote ? `. Skipped ${skippedNote} file(s).` : "."}`,
        summary: `0 matches${skippedNote ? `; skipped ${skippedNote}` : ""}`,
      };
    }

    let content = capText(output.join("\n"), 60_000);
    if (truncated) content += `\n... [showing first ${matches} matches]`;
    return {
      content,
      summary: `${matches} matches in ${filesWithMatches} files${truncated ? "+" : ""}${skippedNote ? `; skipped ${skippedNote}` : ""}`,
    };
  },
};
