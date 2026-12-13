import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import { InputError } from "../../tools/input.js";
import type { JobHandler, JobId, JobRecord, ScheduleKind, ScheduleRecord } from "./types.js";

/** Minimal 5-field cron matcher: minute hour dom month dow (dow 0=Sun). Supports *, values, lists, ranges, steps. */
export function cronMatches(expression: string, date: Date): boolean {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new InputError(`Cron expression must have 5 fields: "${expression}".`);
  const values = [date.getMinutes(), date.getHours(), date.getDate(), date.getMonth() + 1, date.getDay()];
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return fields.every((field, index) => {
    const [min, max] = ranges[index];
    const value = values[index];
    return field.split(",").some((part) => {
      const [base, stepText] = part.split("/");
      const step = stepText ? Number(stepText) : 1;
      if (!Number.isFinite(step) || step <= 0) return false;
      let lo = min;
      let hi = max;
      if (base !== "*") {
        if (base.includes("-")) {
          const [a, b] = base.split("-").map(Number);
          lo = a; hi = b;
        } else {
          lo = Number(base); hi = lo;
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
      return value >= lo && value <= hi && ((value - lo) % step === 0);
    });
  });
}

export function nextCronRun(expression: string, from: Date = new Date()): Date {
  const cursor = new Date(from);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  for (let i = 0; i < 60 * 24 * 366; i++) {
    if (cronMatches(expression, cursor)) return new Date(cursor);
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  throw new InputError(`No run found for cron "${expression}" within a year.`);
}

export class JobService extends Service {
  static provide = "jobs";

  private readonly jobs = new Map<string, JobRecord>();
  private readonly handlers = new Map<string, JobHandler>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly schedules = new Map<string, ScheduleRecord>();
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(ctx: Context) {
    super(ctx);
  }

  registerHandler(name: string, handler: JobHandler): () => void {
    this.handlers.set(name, handler);
    return () => { if (this.handlers.get(name) === handler) this.handlers.delete(name); };
  }

  async run(name: string, payload?: unknown): Promise<JobRecord> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`No handler registered for job "${name}".`);
    const record: JobRecord = {
      id: randomUuid() as JobId,
      name,
      status: "running",
      createdAt: Date.now(),
      startedAt: Date.now(),
      attempts: 1,
    };
    void payload;
    this.jobs.set(record.id, record);
    const controller = new AbortController();
    this.controllers.set(record.id, controller);
    this.ctx.emit("job/started", { id: record.id, name });
    try {
      record.result = await handler({ ...record }, controller.signal);
      record.status = "cancelled" === record.status ? "cancelled" : "completed";
      if (controller.signal.aborted) record.status = "cancelled";
    } catch (error) {
      record.status = controller.signal.aborted ? "cancelled" : "failed";
      record.error = error instanceof Error ? error.message : String(error);
    } finally {
      record.finishedAt = Date.now();
      this.controllers.delete(record.id);
      this.ctx.emit("job/finished", { id: record.id, name, status: record.status });
    }
    return { ...record };
  }

  cancel(id: string): boolean {
    const controller = this.controllers.get(id);
    if (controller) { controller.abort(); return true; }
    const job = this.jobs.get(id);
    if (job && job.status === "pending") { job.status = "cancelled"; return true; }
    return false;
  }

  get(id: string): JobRecord | undefined {
    const found = this.jobs.get(id);
    return found ? { ...found } : undefined;
  }

  list(): JobRecord[] {
    return [...this.jobs.values()].map((job) => ({ ...job })).sort((a, b) => b.createdAt - a.createdAt);
  }

  schedule(input: { name: string; kind: ScheduleKind; runAt?: number; delayMs?: number; intervalMs?: number; cron?: string; handler: JobHandler }): ScheduleRecord {
    const id = randomUuid();
    const record: ScheduleRecord = {
      id,
      name: input.name,
      kind: input.kind,
      runAt: input.runAt ?? (input.delayMs !== undefined ? Date.now() + Math.max(0, input.delayMs) : undefined),
      intervalMs: input.intervalMs,
      cron: input.cron,
      enabled: true,
      runs: 0,
    };
    if (input.kind === "interval") {
      if (!input.intervalMs || input.intervalMs < 10) throw new InputError("Interval schedules need intervalMs >= 10.");
      record.nextRunAt = Date.now() + input.intervalMs;
    } else if (input.kind === "cron") {
      if (!input.cron) throw new InputError("Cron schedules need a cron expression.");
      record.nextRunAt = nextCronRun(input.cron).getTime();
    } else {
      if (record.runAt === undefined) record.runAt = Date.now();
      record.nextRunAt = record.runAt;
    }
    this.schedules.set(id, record);
    this.handlers.set(`schedule:${id}`, input.handler);
    const timer = setInterval(() => { void this.tick(id); }, 250);
    if (typeof (timer as { unref?: () => void }).unref === "function") (timer as { unref: () => void }).unref();
    this.timers.push(timer);
    this.ctx.emit("schedule/created", { id, name: input.name, kind: input.kind });
    return { ...record };
  }

  private async tick(id: string): Promise<void> {
    const record = this.schedules.get(id);
    if (!record || !record.enabled || record.nextRunAt === undefined) return;
    if (Date.now() < record.nextRunAt) return;
    const handler = this.handlers.get(`schedule:${id}`);
    record.lastRunAt = Date.now();
    record.runs++;
    if (record.kind === "once") {
      record.enabled = false;
      record.nextRunAt = undefined;
    } else if (record.kind === "interval") {
      record.nextRunAt = Date.now() + (record.intervalMs ?? 1000);
    } else if (record.cron) {
      try { record.nextRunAt = nextCronRun(record.cron).getTime(); } catch { record.enabled = false; }
    }
    if (handler) {
      try { await handler({ id: randomUuid() as JobId, name: record.name, status: "running", createdAt: Date.now(), attempts: 1 }, new AbortController().signal); }
      catch { /* schedule handler errors surface via job path when run manually */ }
    }
  }

  listSchedules(): ScheduleRecord[] {
    return [...this.schedules.values()].map((s) => ({ ...s }));
  }

  cancelSchedule(id: string): boolean {
    const record = this.schedules.get(id);
    if (!record) return false;
    record.enabled = false;
    return true;
  }

  async drain(): Promise<void> {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    for (const controller of this.controllers.values()) controller.abort();
  }

  dispose(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }
}
