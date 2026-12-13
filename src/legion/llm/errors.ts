import { HarnessError } from "../kernel/errors.js";
import type { LlmFailure } from "./types.js";

export const LLM_FAILURE_CODES = {
  AUTH: {},
  ABORTED: {},
  EMPTY_RESPONSE: { retryChoice: true },
  INVALID_CONFIG: {},
  INVALID_ADAPTER: {},
  INVALID_PREPARED_CALL: {},
  INVALID_MODEL_INFO: {},
  INVALID_MODEL_CONTEXT: {},
  INVALID_MODEL_MAX_TOKENS: {},
  INVALID_DISCOVERY: {},
  INVALID_CATALOG: {},
  INVALID_DIRECTORY: {},
  MISSING_CREDENTIAL: {},
  NO_ADAPTER: {},
  NO_DISCOVERY: {},
  RATE_LIMIT: { retryChoice: true },
  REGISTRATION_DISPOSED: {},
  TIMEOUT: { retryChoice: true },
  TRANSPORT: { retryChoice: true },
  UNSUPPORTED_REASONING_EFFORT: {},
  UNKNOWN_MODEL: {},
  DUPLICATE_ADAPTER: {},
  DUPLICATE_DIRECTORY: {},
  DUPLICATE_DISCOVERY: {},
  SERVER: { retryChoice: true },
  INVALID_TOOL_ARGUMENTS: { retryChoice: true },
  CONTENT_REFUSED: {},
  UNSUPPORTED_CONTENT: {},
} as const;

export type BuiltinLlmFailureCode = keyof typeof LLM_FAILURE_CODES | `HTTP_${number}`;

export const RETRY_CODE_CHOICES: readonly BuiltinLlmFailureCode[] = Object.freeze(
  (Object.keys(LLM_FAILURE_CODES) as Array<keyof typeof LLM_FAILURE_CODES>).filter(
    (code) => "retryChoice" in LLM_FAILURE_CODES[code],
  ),
);

export interface LlmErrorOptions extends ErrorOptions {
  status?: number;
  providerRetryAfterMs?: number;
  requestId?: string;
}

export class LlmError extends HarnessError<string> {
  readonly failure: LlmFailure;

  constructor(message: string, code: BuiltinLlmFailureCode, options: LlmErrorOptions = {}) {
    super(code, message, { cause: options.cause });
    this.name = "LlmError";
    this.failure = Object.freeze({
      message,
      code,
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(options.providerRetryAfterMs === undefined
        ? {}
        : { providerRetryAfterMs: options.providerRetryAfterMs }),
      ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
    });
  }

  static fromFailure(failure: LlmFailure, options: ErrorOptions = {}): LlmError {
    return new LlmError(failure.message, failure.code as BuiltinLlmFailureCode, {
      ...failure,
      ...options,
    });
  }
}

export function isLlmError(value: unknown): value is LlmError {
  return value instanceof LlmError;
}
