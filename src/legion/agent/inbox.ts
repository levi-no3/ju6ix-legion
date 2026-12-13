import type { AgentInput } from "./types.js";

type Waiter = {
  resolve: (value: AgentInput | undefined) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

export class AgentInbox {
  private readonly queue: AgentInput[] = [];
  private readonly waiters = new Set<Waiter>();
  private closed = false;

  push(input: AgentInput): void {
    if (this.closed) throw new Error("Agent inbox is closed.");
    const waiter = this.waiters.values().next().value as Waiter | undefined;
    if (waiter) {
      this.waiters.delete(waiter);
      waiter.signal?.removeEventListener("abort", waiter.onAbort!);
      waiter.resolve(input);
      return;
    }
    this.queue.push(input);
  }

  next(signal?: AbortSignal): Promise<AgentInput | undefined> {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
    if (this.closed) return Promise.resolve(undefined);
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<AgentInput | undefined>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal };
      if (signal) {
        waiter.onAbort = () => {
          this.waiters.delete(waiter);
          reject(signal.reason);
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.waiters.add(waiter);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters) {
      waiter.signal?.removeEventListener("abort", waiter.onAbort!);
      waiter.resolve(undefined);
    }
    this.waiters.clear();
  }

  get size(): number {
    return this.queue.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<AgentInput> {
    for (;;) {
      const input = await this.next();
      if (!input) return;
      yield input;
    }
  }
}
