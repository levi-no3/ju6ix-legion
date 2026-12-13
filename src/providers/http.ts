import { setTimeout as delay } from "node:timers/promises";

export class ProviderError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

function retryAfterMs(response: Response): number | null {
  const value = response.headers.get("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(30_000, seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, Math.min(30_000, date - Date.now()));
  return null;
}

async function errorFromResponse(response: Response): Promise<ProviderError> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  let message = text.trim();
  try {
    const data = JSON.parse(text) as {
      error?: string | { message?: unknown };
      message?: unknown;
    };
    if (typeof data.error === "string") message = data.error;
    else if (typeof data.error?.message === "string") message = data.error.message;
    else if (typeof data.message === "string") message = data.message;
  } catch {
    message = text.trim();
  }
  if (!message) message = response.statusText || "request failed";
  if (message.length > 1200) message = `${message.slice(0, 1200)}...`;
  return new ProviderError(`HTTP ${response.status}: ${message}`, response.status);
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  retries = 2,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, { ...init, signal });
      if (response.ok) return response;

      const error = await errorFromResponse(response);
      if (!RETRYABLE_STATUS.has(response.status) || attempt >= retries) throw error;
      const wait = retryAfterMs(response) ?? 700 * 2 ** attempt;
      await delay(wait, undefined, { signal });
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ProviderError) throw error;
      lastError = error;
      if (attempt >= retries) break;
      await delay(700 * 2 ** attempt, undefined, { signal });
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError ?? "request failed");
  throw new Error(`Network error: ${message}`);
}

export function requestSignal(outer?: AbortSignal, timeoutMs = 10 * 60_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return outer ? AbortSignal.any([outer, timeout]) : timeout;
}

export function versionedAiUrl(baseUrl: string, suffix: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return /\/v\d+(?:beta)?$/i.test(base) ? `${base}${suffix}` : `${base}/v1${suffix}`;
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return "Request timed out.";
    if (error.name === "AbortError") return "Request aborted.";
    return error.message;
  }
  return String(error);
}
