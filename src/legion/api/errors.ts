/**
 * API error framing.
 *
 * @module legion/api/errors
 */

import { HarnessError } from "../kernel/errors.js";

/** An error with an explicit HTTP status and stable code. */
export class ApiError extends HarnessError {
  readonly status: number;

  constructor(code: string, message: string, status = 400, details?: Record<string, unknown>) {
    super(code, message, details === undefined ? {} : { details });
    this.name = "ApiError";
    this.status = status;
  }
}

export function apiBadRequest(message: string, code = "API_BAD_REQUEST"): ApiError {
  return new ApiError(code, message, 400);
}

export function apiNotFound(message: string, code = "API_NOT_FOUND"): ApiError {
  return new ApiError(code, message, 404);
}

export function apiUnauthorized(message = "A valid token is required."): ApiError {
  return new ApiError("API_UNAUTHORIZED", message, 401);
}

export function apiForbidden(message = "The principal may not call this endpoint."): ApiError {
  return new ApiError("API_FORBIDDEN", message, 403);
}

/** Map any thrown value to a safe HTTP status. */
export function apiErrorStatus(error: unknown): number {
  if (error instanceof ApiError) return error.status;
  if (error instanceof HarnessError) {
    if (error.code.endsWith("NOT_FOUND")) return 404;
    if (error.code.includes("CONFLICT") || error.code.includes("DUPLICATE")) return 409;
    if (error.code.includes("UNAUTHORIZED")) return 401;
    if (error.code.includes("FORBIDDEN") || error.code.includes("DENIED")) return 403;
    if (error.code.includes("INVALID") || error.code.includes("REQUIRED")) return 400;
  }
  return 500;
}

/** Build the wire error body for a thrown value. */
export function apiErrorBody(error: unknown): {
  error: { code: string; message: string; details?: Record<string, unknown> };
} {
  if (error instanceof ApiError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined || Object.keys(error.details).length === 0
          ? {}
          : { details: { ...error.details } }),
      },
    };
  }
  if (error instanceof HarnessError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined || Object.keys(error.details).length === 0
          ? {}
          : { details: { ...error.details } }),
      },
    };
  }
  if (error instanceof Error) {
    return { error: { code: "API_INTERNAL", message: error.message } };
  }
  return { error: { code: "API_INTERNAL", message: String(error) } };
}
