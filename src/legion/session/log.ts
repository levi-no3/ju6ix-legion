import { deepFreeze } from "../kernel/values.js";
import type { SessionEvent } from "./types.js";

export type SessionEventListener = (event: SessionEvent) => void;

export class SessionLog {
  private readonly entries: SessionEvent[];
  private readonly listeners = new Set<SessionEventListener>();

  constructor(seed: readonly SessionEvent[] = []) {
    this.entries = [];
    for (const event of seed) {
      const expected = this.entries.length;
      if (event.seq !== expected) {
        throw new Error(`Session event seq ${event.seq} does not follow ${expected - 1}`);
      }
      if (!event.type) throw new Error("Session event type must be non-empty");
      this.entries.push(deepFreeze(structuredClone(event)));
    }
  }

  get seq(): number {
    return this.entries.length;
  }

  get lastSeq(): number {
    return this.entries.length - 1;
  }

  append<T>(type: string, data: T, time = Date.now()): SessionEvent<T> {
    if (!type || type.trim() !== type) {
      throw new Error("Session event type must be a non-blank trimmed string");
    }
    const event: SessionEvent<T> = deepFreeze({
      seq: this.entries.length,
      time,
      type,
      data: structuredClone(data),
    });
    this.entries.push(event as SessionEvent);
    for (const listener of [...this.listeners]) {
      try {
        listener(event as SessionEvent);
      } catch {
        // Observers cannot veto or roll back a committed append.
      }
    }
    return event;
  }

  eventAt(seq: number): SessionEvent | undefined {
    return this.entries[seq];
  }

  slice(from = 0, to = this.entries.length): SessionEvent[] {
    return this.entries.slice(from, to);
  }

  all(): readonly SessionEvent[] {
    return this.entries;
  }

  subscribe(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
