import type { SessionEvent } from "../session/types.js";

const TEXT_KEYS = [
  "text",
  "message",
  "content",
  "result",
  "input",
  "arguments",
  "output",
  "title",
  "description",
  "error",
  "name",
] as const;

/**
 * Flatten the human-readable text carried by one session event.
 *
 * Surface messages (`user/message`, `assistant/message`, `tool/result`, ...)
 * store an `LlmMessage` under `data.message`; tool events vary. The extractor
 * walks known text-bearing fields and stops at a `text` content block, so tool
 * arguments and results are searchable without inventing a schema per event.
 */
export function eventText(event: SessionEvent): string {
  const parts: string[] = [];
  const seen = new Set<object>();

  const visit = (value: unknown, depth: number): void => {
    if (value === null || value === undefined || depth > 8) return;
    if (typeof value === "string") {
      if (value) parts.push(value);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
      return;
    }
    if (typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      if (record.text) parts.push(record.text);
      return;
    }
    for (const key of TEXT_KEYS) {
      if (key in record) visit(record[key], depth + 1);
    }
  };

  visit(event.data, 0);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Build a short excerpt around the first match.
 * Case handling follows the search request; the excerpt always preserves the
 * original text casing.
 */
export function sessionSearchSnippet(
  text: string,
  query: string,
  caseSensitive = false,
  radius = 80,
): string {
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const index = haystack.indexOf(needle);
  if (index === -1) {
    return text.length > radius * 2 ? `${text.slice(0, radius * 2)}…` : text;
  }
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + query.length + radius);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
