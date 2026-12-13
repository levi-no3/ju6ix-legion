const DEFAULT_RETRYABLE_CODES = [
  "EMPTY_RESPONSE",
  "INVALID_TOOL_ARGUMENTS",
  "RATE_LIMIT",
  "SERVER",
  "TIMEOUT",
  "TRANSPORT",
] as const;

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_INITIAL_DELAY_MS = 500;
const DEFAULT_MAX_DELAY_MS = 10_000;
const DEFAULT_JITTER_RATIO = 0.1;

export interface RetryBackoffConfig {
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
}

export interface NormalRetryPolicyConfig {
  mode: "normal";
  maxRetries?: number;
  retryableCodes?: string[];
  backoff?: RetryBackoffConfig;
}

export interface AlwaysRetryPolicyConfig {
  mode: "always";
  backoff?: RetryBackoffConfig;
}

export type RetryPolicyConfig = NormalRetryPolicyConfig | AlwaysRetryPolicyConfig;

export interface ResolvedRetryPolicy {
  readonly mode: "normal" | "always";
  readonly maxRetries: number;
  readonly retryableCodes: readonly string[];
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly jitterRatio: number;
}

function resolveBackoff(config: RetryBackoffConfig | undefined): {
  initialDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
} {
  const initialDelayMs = config?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const maxDelayMs = config?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const jitterRatio = config?.jitterRatio ?? DEFAULT_JITTER_RATIO;
  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0) {
    throw new Error("retry initialDelayMs must be a positive finite number");
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0) {
    throw new Error("retry maxDelayMs must be a positive finite number");
  }
  if (initialDelayMs > maxDelayMs) {
    throw new Error("retry initialDelayMs must not exceed maxDelayMs");
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new Error("retry jitterRatio must be between 0 and 1");
  }
  return { initialDelayMs, maxDelayMs, jitterRatio };
}

export function resolveRetryPolicy(config?: RetryPolicyConfig): ResolvedRetryPolicy {
  const backoff = resolveBackoff(config?.backoff);
  if (!config) {
    return Object.freeze({
      mode: "normal",
      maxRetries: DEFAULT_MAX_RETRIES,
      retryableCodes: Object.freeze([...DEFAULT_RETRYABLE_CODES]),
      ...backoff,
    });
  }
  if (config.mode === "always") {
    return Object.freeze({
      mode: "always",
      maxRetries: 0,
      retryableCodes: Object.freeze([]),
      ...backoff,
    });
  }
  if (config.mode !== "normal") throw new Error('retry mode must be "normal" or "always"');
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new Error("retry maxRetries must be a non-negative safe integer");
  }
  const retryableCodes = config.retryableCodes ?? [...DEFAULT_RETRYABLE_CODES];
  if (retryableCodes.length === 0) throw new Error("retry retryableCodes must not be empty");
  if (new Set(retryableCodes).size !== retryableCodes.length) {
    throw new Error("retry retryableCodes must not contain duplicates");
  }
  return Object.freeze({
    mode: "normal",
    maxRetries,
    retryableCodes: Object.freeze([...retryableCodes]),
    ...backoff,
  });
}

export function isRetryable(policy: ResolvedRetryPolicy, code: string): boolean {
  return policy.mode === "always" || policy.retryableCodes.includes(code);
}

export function backoffDelay(
  policy: ResolvedRetryPolicy,
  attempt: number,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, Math.trunc(attempt));
  const base = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** exponent);
  const jitter = (random() * 2 - 1) * policy.jitterRatio;
  return Math.max(0, Math.min(policy.maxDelayMs, Math.round(base * (1 + jitter))));
}

export function shouldRetry(
  policy: ResolvedRetryPolicy,
  code: string,
  attempt: number,
): boolean {
  if (policy.mode === "always") return true;
  return attempt < policy.maxRetries && isRetryable(policy, code);
}
