/**
 * Deadlines, timeouts and idle watchdogs built on Node.js timers.
 *
 * Adapted from MIT-licensed upstream code. See THIRD_PARTY_NOTICES.md for
 * attribution.
 *
 * @module legion/kernel/timeout
 */

import { HarnessError, KERNEL_ERROR_CODES } from "./errors.js";

const ABORTED = "ABORTED";

export class TimeoutError extends HarnessError {
  constructor(message = "Operation timed out", details?: Record<string, unknown>) {
    super(KERNEL_ERROR_CODES.TIMEOUT, message, { details });
    this.name = "TimeoutError";
  }
}

export class AbortError extends HarnessError {
  constructor(message = "Operation aborted", details?: Record<string, unknown>) {
    super(ABORTED, message, { details });
    this.name = "AbortError";
  }
}

/** A monotonic deadline measured from construction. */
export interface Deadline {
  /** Absolute `Date.now()` instant at which the deadline expires. */
  readonly at: number;
  /** Milliseconds left, or 0 once expired. */
  readonly remaining: number;
  /** True once the deadline has passed. */
  readonly expired: boolean;
}

export function createDeadline(ms: number, now = Date.now()): Deadline {
  const at = now + Math.max(0, ms);
  return {
    at,
    get remaining() {
      return Math.max(0, at - Date.now());
    },
    get expired() {
      return Date.now() >= at;
    },
  };
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AbortError("Delayed operation aborted"));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, ms));
    timer.unref?.();
    const onAbort = (): void => {
      cleanup();
      reject(new AbortError("Delayed operation aborted"));
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Race `promise` against a timeout, aborting the optional signal. */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label = "operation",
  signal?: AbortSignal,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${ms}ms`)), Math.max(0, ms));
    timer.unref?.();
  });
  const aborted = new Promise<never>((_, reject) => {
    if (!signal) return;
    onAbort = () => reject(new AbortError(`${label} aborted`));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, timeout, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** Produce a signal that aborts when `parent` aborts or after `ms`. */
export function timeoutOf(parent: AbortSignal | undefined, ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new TimeoutError(`timed out after ${ms}ms`)), Math.max(0, ms));
  timer.unref?.();
  if (!parent) {
    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    return controller.signal;
  }
  if (parent.aborted) {
    clearTimeout(timer);
    controller.abort(parent.reason);
    return controller.signal;
  }
  const onAbort = (): void => {
    clearTimeout(timer);
    controller.abort(parent.reason);
  };
  parent.addEventListener("abort", onAbort, { once: true });
  controller.signal.addEventListener("abort", () => parent.removeEventListener("abort", onAbort), { once: true });
  return controller.signal;
}

/** Fires once no activity has been observed for `ms`. */
export class IdleWatchdog {
  private timer: NodeJS.Timeout | undefined;
  private readonly ms: number;
  private readonly onIdle: () => void;
  private stopped = false;

  constructor(ms: number, onIdle: () => void) {
    this.ms = Math.max(1, ms);
    this.onIdle = onIdle;
    this.touch();
  }

  touch(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.stopped) this.onIdle();
    }, this.ms);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
