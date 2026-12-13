/** Input normalization shared by Team task commands. */

import { TEAM_ERROR_CODES, TeamError } from "./errors.js";

/**
 * Normalize one required human-authored string.
 * @param value - raw input value.
 * @param field - diagnostic field name.
 * @param maxLength - maximum normalized character count.
 * @returns trimmed non-empty text.
 */
export function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new TeamError(`${field} must be a string`, TEAM_ERROR_CODES.invalidArgument);
  }
  const text = value.trim();
  if (text.length === 0) {
    throw new TeamError(`${field} must be non-empty`, TEAM_ERROR_CODES.invalidArgument);
  }
  if (text.length > maxLength) {
    throw new TeamError(
      `${field} exceeds ${maxLength} characters`,
      TEAM_ERROR_CODES.invalidArgument,
    );
  }
  return text;
}

/**
 * Normalize one workspace-relative path prefix without treating it as a lock.
 * @param value - user-authored path prefix.
 * @returns normalized slash-separated prefix.
 */
export function writeScope(value: string): string {
  const normalized = value
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "")
    .replace(/\/+$/u, "");
  const segments = normalized.split("/");
  if (
    normalized.length === 0 ||
    value.startsWith("/") ||
    /^[a-z]:/iu.test(normalized) ||
    segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")
  ) {
    throw new TeamError(
      `invalid workspace-relative write scope ${JSON.stringify(value)}`,
      TEAM_ERROR_CODES.invalidWriteScope,
    );
  }
  return normalized;
}
