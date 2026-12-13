import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { GuardOptions, GuardVerdict, ToolCallRecord } from "./types.js";

function fingerprint(name: string, args: unknown): string {
  let text: string;
  if (typeof args === "string") text = args;
  else {
    try { text = JSON.stringify(args); } catch { text = String(args); }
  }
  return `${name}\n${text}`;
}

export class GuardService extends Service {
  static provide = "guard";

  private readonly maxRepeats: number;
  private readonly maxConsecutiveErrors: number;
  private readonly defaultTimeoutMs: number;
  private readonly history = new Map<string, ToolCallRecord[]>();

  constructor(ctx: Context, options: GuardOptions = {}) {
    super(ctx);
    this.maxRepeats = Math.max(1, options.maxIdenticalRepeats ?? 3);
    this.maxConsecutiveErrors = Math.max(1, options.maxConsecutiveErrors ?? 5);
    this.defaultTimeoutMs = Math.max(100, options.defaultTimeoutMs ?? 120_000);
  }

  check(sessionId: string, name: string, args: unknown): GuardVerdict {
    const records = this.history.get(sessionId) ?? [];
    const key = fingerprint(name, args);
    let repeatCount = 0;
    for (let index = records.length - 1; index >= 0; index--) {
      if (fingerprint(records[index].name, records[index].arguments) === key) repeatCount++;
      else break;
    }
    if (repeatCount >= this.maxRepeats) {
      return { allowed: false, kind: "block", reason: `Repeated identical tool call "${name}" ${repeatCount} times. Change approach or arguments.`, repeatCount };
    }
    let consecutiveErrors = 0;
    for (let index = records.length - 1; index >= 0; index--) {
      if (records[index].failed) consecutiveErrors++;
      else break;
    }
    if (consecutiveErrors >= this.maxConsecutiveErrors) {
      return { allowed: false, kind: "block", reason: `${consecutiveErrors} consecutive tool errors. Reassess before continuing.`, repeatCount };
    }
    if (repeatCount >= 2) {
      return { allowed: true, kind: "warn", reason: `Tool "${name}" called ${repeatCount} times with identical arguments.`, repeatCount };
    }
    return { allowed: true, kind: "allow", repeatCount };
  }

  record(sessionId: string, name: string, args: unknown, failed = false): void {
    const list = this.history.get(sessionId) ?? [];
    list.push({ name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? null), at: Date.now(), failed });
    if (list.length > 200) list.splice(0, list.length - 200);
    this.history.set(sessionId, list);
  }

  historyFor(sessionId: string): readonly ToolCallRecord[] {
    return this.history.get(sessionId) ?? [];
  }

  reset(sessionId?: string): void {
    if (sessionId) this.history.delete(sessionId);
    else this.history.clear();
  }

  timeoutFor(toolTimeoutMs?: number): number {
    return toolTimeoutMs && toolTimeoutMs > 0 ? toolTimeoutMs : this.defaultTimeoutMs;
  }

  async withTimeout<T>(promise: Promise<T>, timeoutMs?: number, signal?: AbortSignal): Promise<T> {
    const limit = this.timeoutFor(timeoutMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Operation timed out after ${limit}ms.`)), limit);
    });
    try {
      if (signal) {
        if (signal.aborted) throw new Error("Aborted.");
        return await Promise.race([
          promise,
          timeoutPromise,
          new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("Aborted.")), { once: true })),
        ]);
      }
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
