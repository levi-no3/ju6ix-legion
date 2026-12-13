/**
 * Local, dependency-free product telemetry.
 *
 * Events are kept in a bounded in-memory ring and can be flushed as JSON
 * lines. Nothing is sent over the network.
 *
 * @module legion/host/telemetry
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";

export interface TelemetryEvent {
  name: string;
  at: number;
  attributes: Record<string, unknown>;
}

export interface TelemetryOptions {
  /** Ring size; defaults to 500 events. */
  maxEvents?: number;
  /** Optional JSONL destination. */
  file?: string;
  /** Clock override. */
  now?: () => number;
}

export class TelemetryService extends Service {
  static provide = "telemetry";

  private readonly maxEvents: number;
  private readonly file: string | undefined;
  private readonly now: () => number;
  private readonly events: TelemetryEvent[] = [];
  private pending: TelemetryEvent[] = [];
  private total = 0;

  constructor(ctx: Context, options: TelemetryOptions = {}) {
    super(ctx);
    const maxEvents = options.maxEvents ?? 500;
    if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) {
      throw new TypeError("maxEvents must be a positive safe integer.");
    }
    this.maxEvents = maxEvents;
    this.file = options.file === undefined ? undefined : path.resolve(options.file);
    this.now = options.now ?? Date.now;
  }

  /** Record one event; attributes are shallow-copied. */
  record(name: string, attributes: Record<string, unknown> = {}): TelemetryEvent {
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new Error("Telemetry event name must be non-empty.");
    }
    const event: TelemetryEvent = {
      name: name.trim(),
      at: this.now(),
      attributes: { ...attributes },
    };
    this.total += 1;
    this.events.push(event);
    while (this.events.length > this.maxEvents) this.events.shift();
    this.pending.push(event);
    return event;
  }

  /** Most recent events, oldest first. */
  recent(limit = this.maxEvents): TelemetryEvent[] {
    const count = Math.max(0, Math.min(this.maxEvents, Math.floor(limit)));
    return this.events.slice(-count).map((event) => ({
      ...event,
      attributes: { ...event.attributes },
    }));
  }

  /** Event count and ring capacity. */
  stats(): { total: number; retained: number; capacity: number } {
    return { total: this.total, retained: this.events.length, capacity: this.maxEvents };
  }

  /** Append pending events to the configured file. */
  async flush(): Promise<number> {
    if (this.file === undefined || this.pending.length === 0) return 0;
    const batch = this.pending;
    this.pending = [];
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.appendFile(
        this.file,
        batch.map((event) => `${JSON.stringify(event)}\n`).join(""),
        "utf8",
      );
      return batch.length;
    } catch (error) {
      this.pending = [...batch, ...this.pending];
      this.ctx.emit("host/telemetry-flush-failed", { error: String(error) });
      return 0;
    }
  }

  async dispose(): Promise<void> {
    await this.flush();
  }
}
