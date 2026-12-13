/**
 * Small request-body validation helpers shared by API controllers.
 *
 * @module legion/api/helpers
 */

import { apiBadRequest } from "./errors.js";

export function bodyObject(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw apiBadRequest("Request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

export function optionalString(
  body: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw apiBadRequest(`"${key}" must be a non-empty string.`);
  }
  return value;
}

export function requiredString(body: Record<string, unknown>, key: string): string {
  const value = optionalString(body, key);
  if (value === undefined) throw apiBadRequest(`"${key}" is required.`);
  return value;
}

export function optionalInteger(
  body: Record<string, unknown>,
  key: string,
  minimum = 0,
): number | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw apiBadRequest(`"${key}" must be a safe integer >= ${minimum}.`);
  }
  return value;
}

export function optionalBoolean(
  body: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw apiBadRequest(`"${key}" must be a boolean.`);
  return value;
}

export function optionalStringArray(
  body: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string")) {
    throw apiBadRequest(`"${key}" must be a non-empty array of strings.`);
  }
  return value as string[];
}
