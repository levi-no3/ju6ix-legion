/**
 * Harness error taxonomy.
 *
 * Every layer (kernel, llm, session, agent, tools, prompt) throws
 * `HarnessError` values carrying a stable machine-readable `code`, so callers
 * can branch on the code instead of matching message text.
 *
 * Ported from `@deepseek-ai/dsh-error` (the `HarnessError` base and taxonomy
 * conventions) for the dependency-free Legion kernel.
 *
 * @module legion/kernel/errors
 */

export type ErrorCode = string;

export interface HarnessErrorOptions {
  /** Structured diagnostic payload, JSON-serializable. */
  details?: Record<string, unknown>;
  cause?: unknown;
}

/** Base class for every error the harness raises deliberately. */
export class HarnessError<Code extends ErrorCode = ErrorCode> extends Error {
  readonly code: Code;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code: Code, message: string, options: HarnessErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "HarnessError";
    this.code = code;
    this.details = options.details === undefined ? undefined : Object.freeze({ ...options.details });
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function isHarnessError(error: unknown): error is HarnessError {
  return error instanceof HarnessError;
}

export function hasErrorCode(error: unknown, code: ErrorCode): boolean {
  return isHarnessError(error) && error.code === code;
}

/** Human-readable message for any thrown value. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Compose a human-readable description including the error code. */
export function describeHarnessError(error: unknown): string {
  if (isHarnessError(error)) return `${error.message} (${error.code})`;
  return errorMessage(error);
}

/** Wrap an arbitrary thrown value in a HarnessError, preserving the cause. */
export function wrapError(code: ErrorCode, error: unknown, message?: string): HarnessError {
  if (isHarnessError(error) && error.code === code) return error;
  return new HarnessError(code, message ?? errorMessage(error), { cause: error });
}

// ---------------------------------------------------------------------------
// Code taxonomy. Codes are stable strings; group prefixes are documented here
// so every package throws from the same catalog.
// ---------------------------------------------------------------------------

export const KERNEL_ERROR_CODES = {
  INVALID_PLUGIN: "INVALID_PLUGIN",
  DUPLICATE_SERVICE: "DUPLICATE_SERVICE",
  SERVICE_NOT_FOUND: "SERVICE_NOT_FOUND",
  SERVICE_INJECTION_CYCLE: "SERVICE_INJECTION_CYCLE",
  SERVICE_DISPOSED: "SERVICE_DISPOSED",
  PLUGIN_DISPOSED: "PLUGIN_DISPOSED",
  INVALID_CONFIG: "INVALID_CONFIG",
  SCOPE_INVALID: "SCOPE_INVALID",
  TIMEOUT: "TIMEOUT",
} as const;

export const LLM_ERROR_CODES = {
  NO_ADAPTER: "NO_ADAPTER",
  INVALID_ADAPTER: "INVALID_ADAPTER",
  DUPLICATE_ADAPTER: "DUPLICATE_ADAPTER",
  UNKNOWN_MODEL: "UNKNOWN_MODEL",
  UNSUPPORTED_REASONING_EFFORT: "UNSUPPORTED_REASONING_EFFORT",
  INVALID_PREPARED_CALL: "INVALID_PREPARED_CALL",
  INVALID_MODEL_INFO: "INVALID_MODEL_INFO",
  INVALID_MODEL_CONTEXT: "INVALID_MODEL_CONTEXT",
  INVALID_MODEL_REASONING: "INVALID_MODEL_REASONING",
  INVALID_MODEL_MAX_TOKENS: "INVALID_MODEL_MAX_TOKENS",
  INVALID_CATALOG: "INVALID_CATALOG",
  INVALID_DIRECTORY: "INVALID_DIRECTORY",
  DUPLICATE_DIRECTORY: "DUPLICATE_DIRECTORY",
  NO_DISCOVERY: "NO_DISCOVERY",
  INVALID_DISCOVERY: "INVALID_DISCOVERY",
  DUPLICATE_DISCOVERY: "DUPLICATE_DISCOVERY",
  MISSING_CREDENTIAL: "MISSING_CREDENTIAL",
  REGISTRATION_DISPOSED: "REGISTRATION_DISPOSED",
  AUTH: "AUTH",
  RATE_LIMIT: "RATE_LIMIT",
  TIMEOUT: "TIMEOUT",
  TRANSPORT: "TRANSPORT",
  ABORTED: "ABORTED",
  INVALID_STREAM: "INVALID_STREAM",
} as const;

export const SESSION_ERROR_CODES = {
  SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
  INVALID_SESSION: "INVALID_SESSION",
  INVALID_EVENT: "INVALID_EVENT",
  PERSISTENCE_FAILED: "PERSISTENCE_FAILED",
  MIGRATION_FAILED: "MIGRATION_FAILED",
  UNSUPPORTED_FORMAT: "UNSUPPORTED_FORMAT",
  READ_ONLY: "READ_ONLY",
} as const;

export const AGENT_ERROR_CODES = {
  AGENT_NOT_FOUND: "AGENT_NOT_FOUND",
  AGENT_DISPOSED: "AGENT_DISPOSED",
  NO_FACTORY: "NO_FACTORY",
  INVALID_OPTIONS: "INVALID_OPTIONS",
  INVALID_INBOX_TARGET: "INVALID_INBOX_TARGET",
} as const;

export const TOOL_ERROR_CODES = {
  TOOL_NOT_FOUND: "TOOL_NOT_FOUND",
  DUPLICATE_TOOL: "DUPLICATE_TOOL",
  INVALID_ARGUMENTS: "INVALID_ARGUMENTS",
  INVALID_OUTPUT: "INVALID_OUTPUT",
  TOOL_ABORTED: "TOOL_ABORTED",
  TOOL_TIMEOUT: "TOOL_TIMEOUT",
  TOOL_DENIED: "TOOL_DENIED",
  CONTEXT_UNAVAILABLE: "CONTEXT_UNAVAILABLE",
  GUARD_REJECTED: "GUARD_REJECTED",
} as const;

export const PROMPT_ERROR_CODES = {
  INVALID_SECTION: "INVALID_SECTION",
  DUPLICATE_SECTION: "DUPLICATE_SECTION",
  INVALID_VARIABLE: "INVALID_VARIABLE",
  CONTEXT_PROVIDER_FAILED: "CONTEXT_PROVIDER_FAILED",
} as const;
