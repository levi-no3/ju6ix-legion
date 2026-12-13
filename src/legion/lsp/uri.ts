/**
 * URI and language-id helpers.
 *
 * @module legion/lsp/uri
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".bat": "bat",
  ".c": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".go": "go",
  ".h": "c",
  ".hpp": "cpp",
  ".html": "html",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".jsx": "javascriptreact",
  ".kt": "kotlin",
  ".lua": "lua",
  ".md": "markdown",
  ".php": "php",
  ".py": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scss": "scss",
  ".sh": "shellscript",
  ".sql": "sql",
  ".svelte": "svelte",
  ".swift": "swift",
  ".toml": "toml",
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".vue": "vue",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".zig": "zig",
};

/** Convert an absolute filesystem path to a `file:` URI. */
export function pathToUri(filePath: string): string {
  return pathToFileURL(path.resolve(filePath)).href;
}

/** Convert a `file:` URI to its filesystem path. */
export function uriToPath(uri: string): string {
  return fileURLToPath(uri);
}

/** True when `value` parses as a `file:` URI. */
export function isFileUri(value: string): boolean {
  return value.startsWith("file:");
}

/** Best-effort language id from a path or URI. */
export function languageIdForPath(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return LANGUAGE_BY_EXTENSION[extension] ?? "plaintext";
}

/** Clamp a protocol position to non-negative safe integers. */
export function normalizePosition(value: unknown): { line: number; character: number } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const line = record.line;
  const character = record.character;
  if (!Number.isSafeInteger(line) || (line as number) < 0) return undefined;
  if (!Number.isSafeInteger(character) || (character as number) < 0) return undefined;
  return { line: line as number, character: character as number };
}

/** Clamp a protocol range to a well-formed one; `undefined` when malformed. */
export function normalizeRange(value: unknown): { start: { line: number; character: number }; end: { line: number; character: number } } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const start = normalizePosition(record.start);
  const end = normalizePosition(record.end);
  if (start === undefined || end === undefined) return undefined;
  return { start, end };
}
