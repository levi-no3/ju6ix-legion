import type { SessionId } from "../kernel/brand.js";
import { SessionLog, type SessionEventListener } from "./log.js";
import type { SessionEvent, SessionHeader } from "./types.js";
import { foldSurface } from "./surface.js";
import type { LlmMessage } from "../llm/types.js";

export interface SessionOptions {
  header: SessionHeader;
  log?: SessionLog;
}

export class Session {
  readonly id: SessionId;
  readonly header: SessionHeader;
  readonly log: SessionLog;

  constructor(options: SessionOptions) {
    this.header = Object.freeze({ ...options.header });
    this.id = this.header.id;
    this.log = options.log ?? new SessionLog();
  }

  get seq(): number {
    return this.log.seq;
  }

  append<T>(type: string, data: T, time?: number): SessionEvent<T> {
    return this.log.append(type, data, time);
  }

  eventAt(seq: number): SessionEvent | undefined {
    return this.log.eventAt(seq);
  }

  subscribe(listener: SessionEventListener): () => void {
    return this.log.subscribe(listener);
  }

  messages(): LlmMessage[] {
    return foldSurface(this.log.all());
  }

  snapshot(): { header: SessionHeader; events: readonly SessionEvent[] } {
    return { header: this.header, events: this.log.all() };
  }
}
