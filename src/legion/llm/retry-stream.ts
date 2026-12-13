import type { GenerateOptions, StreamChunk } from "./types.js";
import { LlmError } from "./errors.js";
import { backoffDelay, shouldRetry, type ResolvedRetryPolicy } from "./retry.js";
import type { LlmRuntime } from "./runtime.js";

function failureOf(error: unknown): { code: string; message: string } {
  if (error instanceof LlmError) return { code: error.code, message: error.message };
  if (error && typeof error === "object" && "code" in error) {
    return {
      code: String((error as { code: unknown }).code),
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    code: "TRANSPORT",
    message: error instanceof Error ? error.message : String(error),
  };
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function* streamWithRetry(
  runtime: LlmRuntime,
  options: GenerateOptions,
  policy: ResolvedRetryPolicy = runtime.retryPolicy(options.provider),
): AsyncIterable<StreamChunk> {
  let attempt = 0;
  for (;;) {
    let emitted = false;
    try {
      for await (const chunk of runtime.stream(options)) {
        if (chunk.type === "error") throw LlmError.fromFailure(chunk.failure);
        emitted = true;
        yield chunk;
      }
      return;
    } catch (error) {
      const failure = failureOf(error);
      if (emitted || !shouldRetry(policy, failure.code, attempt)) throw error;
      const delay = backoffDelay(policy, attempt);
      attempt++;
      await abortableDelay(delay, options.signal);
      runtime.ctx.emit("llm/retry-started", {
        provider: options.provider,
        retry: attempt,
        delayMs: delay,
        failure,
      });
    }
  }
}
