/**
 * Durable reminder registry with an optional persistence backend.
 *
 * Mutations are serialized, so a timer tick, a model tool call, and a host
 * edit cannot interleave between "observe" and "commit". Delivery is delegated
 * to an injected sink; when the sink refuses a delivery the reminder stays due
 * and is retried on the next tick.
 *
 * @module legion/reminder/service
 */

import type { Context } from "../kernel/context.js";
import {
  asReminderId,
  type ReminderId,
  type SessionId,
} from "../kernel/brand.js";
import { randomUuid } from "../kernel/crypto.js";
import { errorMessage } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type { JsonStorageService } from "../storage/service.js";
import {
  DEFAULT_MAX_DELIVERIES,
  MAX_REMINDER_PROMPT_LENGTH,
  MAX_REMINDER_TITLE_LENGTH,
  MIN_EVERY_SECONDS,
  ReminderError,
  type ReminderCreateInput,
  type ReminderDelivery,
  type ReminderFilter,
  type ReminderPatch,
  type ReminderRecord,
  type ReminderStatus,
  type ReminderTiming,
  type ReminderTimingInput,
} from "./types.js";
import { nextCronRun } from "../jobs/service.js";

const DEFAULT_TICK_MS = 1_000;
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 500;
const MAX_HISTORY_LIMIT = 200;

/** Options accepted by {@link ReminderService}. */
export interface ReminderServiceOptions {
  /** Optional JSON persistence for reminders and their delivery history. */
  storage?: JsonStorageService;
  /** Storage key; defaults to `reminders`. */
  storageKey?: string;
  /** Clock override, mainly for tests; defaults to `Date.now`. */
  now?: () => number;
  /**
   * Delivery sink. Resolves once the host has durably accepted the delivery.
   * A rejection leaves the reminder due for the next tick.
   */
  deliver?: (delivery: ReminderDelivery) => void | Promise<void>;
  /** Retained delivery records per reminder; defaults to 200. */
  maxDeliveries?: number;
  /** Pump interval in milliseconds; defaults to 1000. */
  tickMs?: number;
}

interface PersistedReminders {
  version: 1;
  reminders: ReminderRecord[];
  deliveries: Record<string, ReminderDelivery[]>;
}

const STATUSES = new Set<ReminderStatus>(["active", "paused", "ended"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isTiming(value: unknown): value is ReminderTiming {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "after":
      return isSafeInteger(value.afterSeconds) && value.afterSeconds > 0;
    case "at":
      return isSafeInteger(value.at) && value.at > 0;
    case "every":
      return isSafeInteger(value.everySeconds) && value.everySeconds >= MIN_EVERY_SECONDS;
    case "cron":
      return (
        typeof value.expression === "string" &&
        value.expression.trim().split(/\s+/).length === 5
      );
    default:
      return false;
  }
}

function isReminderRecord(value: unknown): value is ReminderRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.title === "string" &&
    value.title.length > 0 &&
    typeof value.prompt === "string" &&
    value.prompt.length > 0 &&
    isTiming(value.timing) &&
    (value.sessionId === undefined || typeof value.sessionId === "string") &&
    typeof value.status === "string" &&
    STATUSES.has(value.status as ReminderStatus) &&
    isSafeInteger(value.revision) &&
    value.revision >= 1 &&
    isSafeInteger(value.createdAt) &&
    isSafeInteger(value.updatedAt) &&
    (value.nextRunAt === null || isSafeInteger(value.nextRunAt)) &&
    (value.lastRunAt === undefined || isSafeInteger(value.lastRunAt)) &&
    isSafeInteger(value.deliveries) &&
    value.deliveries >= 0
  );
}

function isDelivery(value: unknown): value is ReminderDelivery {
  if (!isRecord(value)) return false;
  return (
    typeof value.reminderId === "string" &&
    typeof value.title === "string" &&
    isSafeInteger(value.scheduledAt) &&
    isSafeInteger(value.deliveredAt) &&
    (value.sessionId === undefined || typeof value.sessionId === "string") &&
    typeof value.prompt === "string"
  );
}

function isPersistedState(value: unknown): value is PersistedReminders {
  if (!isRecord(value)) return false;
  if (value.version !== 1 || !Array.isArray(value.reminders)) return false;
  if (!isRecord(value.deliveries)) return false;
  if (!value.reminders.every(isReminderRecord)) return false;
  return Object.values(value.deliveries).every(
    (list) => Array.isArray(list) && list.every(isDelivery),
  );
}

function cloneTiming(timing: ReminderTiming): ReminderTiming {
  return { ...timing };
}

function cloneRecord(record: ReminderRecord): ReminderRecord {
  return { ...record, timing: cloneTiming(record.timing) };
}

function cloneDelivery(delivery: ReminderDelivery): ReminderDelivery {
  return { ...delivery };
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ReminderError(
      "REMINDER_INVALID_TITLE",
      "Reminder title is required and must not be blank.",
    );
  }
  const title = value.trim();
  if (title.length > MAX_REMINDER_TITLE_LENGTH) {
    throw new ReminderError(
      "REMINDER_INVALID_TITLE",
      `Reminder title must be at most ${MAX_REMINDER_TITLE_LENGTH} characters.`,
    );
  }
  return title;
}

function normalizePrompt(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ReminderError(
      "REMINDER_INVALID_PROMPT",
      "Reminder prompt is required and must not be blank.",
    );
  }
  const prompt = value.trim();
  if (prompt.length > MAX_REMINDER_PROMPT_LENGTH) {
    throw new ReminderError(
      "REMINDER_INVALID_PROMPT",
      `Reminder prompt must be at most ${MAX_REMINDER_PROMPT_LENGTH} characters.`,
    );
  }
  return prompt;
}

function requireInteger(value: unknown, name: string): number {
  if (!isSafeInteger(value)) {
    throw new ReminderError(
      "REMINDER_INVALID_TIMING",
      `"${name}" must be a safe integer.`,
    );
  }
  return value;
}

/**
 * Durable reminder registry.
 *
 * `create`, `update`, `pause`, `resume`, `delete`, `runNow`, and `tick` are
 * serialized. Reads may run while a mutation is in flight; they observe the
 * last committed state.
 */
export class ReminderService extends Service {
  static provide = "reminders";

  private readonly storage: JsonStorageService | undefined;
  private readonly storageKey: string;
  private readonly now: () => number;
  private readonly deliverSink: ReminderServiceOptions["deliver"];
  private readonly maxDeliveries: number;
  private readonly tickMs: number;

  private readonly reminders = new Map<ReminderId, ReminderRecord>();
  private readonly deliveries = new Map<ReminderId, ReminderDelivery[]>();
  private tail: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private loading: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(ctx: Context, options: ReminderServiceOptions = {}) {
    super(ctx);
    this.storage = options.storage;
    this.storageKey = options.storageKey ?? "reminders";
    this.now = options.now ?? Date.now;
    this.deliverSink = options.deliver;
    const maxDeliveries = options.maxDeliveries ?? DEFAULT_MAX_DELIVERIES;
    if (!Number.isSafeInteger(maxDeliveries) || maxDeliveries < 1) {
      throw new TypeError("maxDeliveries must be a positive safe integer.");
    }
    this.maxDeliveries = maxDeliveries;
    const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
    if (!Number.isSafeInteger(tickMs) || tickMs < 50) {
      throw new TypeError("tickMs must be a safe integer of at least 50 milliseconds.");
    }
    this.tickMs = tickMs;
  }

  /** Start the delivery pump. Idempotent. */
  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.ctx.emit("reminder/tick-failed", { message: errorMessage(error) });
      });
    }, this.tickMs);
    const timer = this.timer as { unref?: () => void };
    timer.unref?.();
  }

  /** Stop the delivery pump. Idempotent. */
  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  dispose(): void {
    this.stop();
  }

  /** Resolve once every queued mutation has committed. */
  async flush(): Promise<void> {
    await this.tail;
  }

  /** Create and persist one reminder. */
  async create(input: ReminderCreateInput): Promise<ReminderRecord> {
    await this.ensureLoaded();
    return this.enqueue(async () => {
      const now = this.now();
      const title = normalizeTitle(input.title);
      const prompt = normalizePrompt(input.prompt);
      const normalized = this.normalizeTiming(input.timing, now);
      const record: ReminderRecord = {
        id: asReminderId(randomUuid()),
        title,
        prompt,
        timing: normalized.timing,
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        status: "active",
        revision: 1,
        createdAt: now,
        updatedAt: now,
        nextRunAt: normalized.firstRunAt,
        deliveries: 0,
      };
      this.reminders.set(record.id, record);
      await this.persist();
      this.ctx.emit("reminder/created", { id: record.id, title: record.title });
      return cloneRecord(record);
    });
  }

  /** Read one reminder, or `undefined` when it does not exist. */
  async get(id: ReminderId | string): Promise<ReminderRecord | undefined> {
    await this.ensureLoaded();
    const record = this.reminders.get(id as ReminderId);
    return record === undefined ? undefined : cloneRecord(record);
  }

  /** List reminders in delivery order: active first, then paused, then ended. */
  async list(filter: ReminderFilter = {}): Promise<ReminderRecord[]> {
    await this.ensureLoaded();
    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, filter.limit ?? DEFAULT_LIST_LIMIT),
    );
    const rank: Record<ReminderStatus, number> = { active: 0, paused: 1, ended: 2 };
    return [...this.reminders.values()]
      .filter((record) => filter.status === undefined || record.status === filter.status)
      .filter(
        (record) =>
          filter.sessionId === undefined || record.sessionId === filter.sessionId,
      )
      .sort((a, b) => {
        const byStatus = rank[a.status] - rank[b.status];
        if (byStatus !== 0) return byStatus;
        const aNext = a.nextRunAt ?? Number.POSITIVE_INFINITY;
        const bNext = b.nextRunAt ?? Number.POSITIVE_INFINITY;
        if (aNext !== bNext) return aNext - bNext;
        return a.createdAt - b.createdAt;
      })
      .slice(0, limit)
      .map(cloneRecord);
  }

  /** Apply one atomic edit, optionally guarded by an observed revision. */
  async update(
    id: ReminderId | string,
    patch: ReminderPatch,
    options: { expectedRevision?: number } = {},
  ): Promise<ReminderRecord> {
    await this.ensureLoaded();
    return this.enqueue(async () => {
      const record = this.require(id);
      if (
        options.expectedRevision !== undefined &&
        record.revision !== options.expectedRevision
      ) {
        throw new ReminderError(
          "REMINDER_CONFLICT",
          `Reminder "${record.id}" changed after it was read (expected revision ${options.expectedRevision}, current ${record.revision}).`,
        );
      }
      const now = this.now();
      const next: ReminderRecord = { ...record, timing: cloneTiming(record.timing) };
      let material = false;

      if (patch.title !== undefined) {
        const title = normalizeTitle(patch.title);
        if (title !== next.title) {
          next.title = title;
          material = true;
        }
      }
      if (patch.prompt !== undefined) {
        const prompt = normalizePrompt(patch.prompt);
        if (prompt !== next.prompt) {
          next.prompt = prompt;
          material = true;
        }
      }
      if (patch.timing !== undefined) {
        const normalized = this.normalizeTiming(patch.timing, now);
        next.timing = normalized.timing;
        next.nextRunAt = normalized.firstRunAt;
        if (next.status === "ended") next.status = "active";
        material = true;
      }
      if (patch.sessionId !== undefined) {
        if (patch.sessionId === null) {
          if (next.sessionId !== undefined) {
            delete next.sessionId;
            material = true;
          }
        } else if (next.sessionId !== patch.sessionId) {
          next.sessionId = patch.sessionId;
          material = true;
        }
      }
      if (patch.active !== undefined) {
        if (patch.active) {
          if (next.status === "ended") {
            throw new ReminderError(
              "REMINDER_ENDED",
              `Reminder "${next.id}" already fired and cannot be resumed.`,
            );
          }
          if (next.status !== "active") {
            next.status = "active";
            next.nextRunAt = this.resumeNextRun(next, now);
            material = true;
          }
        } else if (next.status === "active") {
          next.status = "paused";
          material = true;
        }
      }

      if (!material) return cloneRecord(record);
      next.revision = record.revision + 1;
      next.updatedAt = now;
      this.reminders.set(next.id, next);
      await this.persist();
      this.ctx.emit("reminder/updated", {
        id: next.id,
        revision: next.revision,
        status: next.status,
      });
      if (record.status !== "active" && next.status === "active") {
        this.ctx.emit("reminder/resumed", { id: next.id, nextRunAt: next.nextRunAt });
      }
      return cloneRecord(next);
    });
  }

  /** Pause an active reminder. */
  async pause(
    id: ReminderId | string,
    options: { expectedRevision?: number } = {},
  ): Promise<ReminderRecord> {
    return this.update(id, { active: false }, options);
  }

  /** Resume a paused reminder from its first future occurrence. */
  async resume(
    id: ReminderId | string,
    options: { expectedRevision?: number } = {},
  ): Promise<ReminderRecord> {
    return this.update(id, { active: true }, options);
  }

  /** Remove one reminder and its delivery history. */
  async delete(id: ReminderId | string): Promise<boolean> {
    await this.ensureLoaded();
    return this.enqueue(async () => {
      const key = id as ReminderId;
      if (!this.reminders.has(key)) return false;
      this.reminders.delete(key);
      this.deliveries.delete(key);
      await this.persist();
      this.ctx.emit("reminder/deleted", { id: key });
      return true;
    });
  }

  /** Deliver one reminder immediately without changing its schedule. */
  async runNow(id: ReminderId | string): Promise<ReminderDelivery> {
    await this.ensureLoaded();
    return this.enqueue(async () => {
      const record = this.require(id);
      const now = this.now();
      const delivery: ReminderDelivery = {
        reminderId: record.id,
        title: record.title,
        scheduledAt: record.nextRunAt ?? now,
        deliveredAt: now,
        ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
        prompt: record.prompt,
      };
      await this.deliverSink?.(cloneDelivery(delivery));
      this.appendDelivery(delivery);
      record.deliveries += 1;
      record.lastRunAt = now;
      await this.persist();
      this.ctx.emit("reminder/delivered", {
        id: record.id,
        title: record.title,
        scheduledAt: delivery.scheduledAt,
        deliveredAt: delivery.deliveredAt,
        ...(delivery.sessionId === undefined ? {} : { sessionId: delivery.sessionId }),
      });
      return cloneDelivery(delivery);
    });
  }

  /** Deliver every reminder that is due at `now`, advancing each schedule. */
  async tick(now = this.now()): Promise<ReminderDelivery[]> {
    await this.ensureLoaded();
    return this.enqueue(async () => {
      const due = [...this.reminders.values()]
        .filter(
          (record) =>
            record.status === "active" &&
            record.nextRunAt !== null &&
            record.nextRunAt <= now,
        )
        .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));

      const delivered: ReminderDelivery[] = [];
      const ended: ReminderRecord[] = [];
      for (const record of due) {
        const scheduledAt = record.nextRunAt as number;
        const delivery: ReminderDelivery = {
          reminderId: record.id,
          title: record.title,
          scheduledAt,
          deliveredAt: now,
          ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
          prompt: record.prompt,
        };
        try {
          await this.deliverSink?.(cloneDelivery(delivery));
        } catch (error) {
          this.ctx.emit("reminder/delivery-failed", {
            id: record.id,
            title: record.title,
            message: errorMessage(error),
          });
          continue;
        }

        this.appendDelivery(delivery);
        record.deliveries += 1;
        record.lastRunAt = now;
        const next = this.nextAfter(record.timing, scheduledAt, now);
        if (next === null) {
          record.status = "ended";
          record.nextRunAt = null;
          ended.push(record);
        } else {
          record.nextRunAt = next;
        }
        delivered.push(cloneDelivery(delivery));
        this.ctx.emit("reminder/delivered", {
          id: record.id,
          title: record.title,
          scheduledAt,
          deliveredAt: now,
          ...(delivery.sessionId === undefined ? {} : { sessionId: delivery.sessionId }),
        });
      }

      if (delivered.length > 0) await this.persist();
      for (const record of ended) {
        this.ctx.emit("reminder/ended", { id: record.id, title: record.title });
      }
      return delivered;
    });
  }

  /** Saved deliveries for one reminder, newest first. */
  async deliveryHistory(
    id: ReminderId | string,
    limit = 50,
  ): Promise<ReminderDelivery[]> {
    await this.ensureLoaded();
    this.require(id);
    const bounded = Math.min(MAX_HISTORY_LIMIT, Math.max(1, limit));
    return (this.deliveries.get(id as ReminderId) ?? [])
      .slice(0, bounded)
      .map(cloneDelivery);
  }

  private require(id: ReminderId | string): ReminderRecord {
    const record = this.reminders.get(id as ReminderId);
    if (record === undefined) {
      throw new ReminderError(
        "REMINDER_NOT_FOUND",
        `Reminder "${String(id)}" does not exist.`,
      );
    }
    return record;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (this.loading === undefined) {
      this.loading = (async () => {
        if (this.storage) {
          const state = await this.storage.read<unknown>(this.storageKey);
          if (state !== undefined) {
            if (!isPersistedState(state)) {
              throw new ReminderError(
                "REMINDER_STATE_INVALID",
                `Reminder state under "${this.storageKey}" is not a version 1 reminder set.`,
              );
            }
            for (const record of state.reminders) {
              this.reminders.set(record.id, cloneRecord(record));
            }
            for (const [id, list] of Object.entries(state.deliveries)) {
              this.deliveries.set(
                id as ReminderId,
                list.map(cloneDelivery),
              );
            }
          }
        }
        this.loaded = true;
      })();
    }
    await this.loading;
  }

  private async persist(): Promise<void> {
    if (!this.storage) return;
    const deliveries: Record<string, ReminderDelivery[]> = {};
    for (const [id, list] of this.deliveries) {
      deliveries[id] = list.map(cloneDelivery);
    }
    const state: PersistedReminders = {
      version: 1,
      reminders: [...this.reminders.values()].map(cloneRecord),
      deliveries,
    };
    await this.storage.write(this.storageKey, state);
  }

  private appendDelivery(delivery: ReminderDelivery): void {
    const list = this.deliveries.get(delivery.reminderId) ?? [];
    list.unshift(cloneDelivery(delivery));
    if (list.length > this.maxDeliveries) list.length = this.maxDeliveries;
    this.deliveries.set(delivery.reminderId, list);
  }

  private normalizeTiming(
    input: ReminderTimingInput,
    now: number,
  ): { timing: ReminderTiming; firstRunAt: number } {
    if (!isRecord(input)) {
      throw new ReminderError(
        "REMINDER_INVALID_TIMING",
        "Reminder timing must be an object.",
      );
    }
    switch (input.kind) {
      case "after": {
        const seconds = requireInteger(input.afterSeconds, "after_seconds");
        if (seconds <= 0) {
          throw new ReminderError(
            "REMINDER_INVALID_TIMING",
            "\"after_seconds\" must be positive.",
          );
        }
        return {
          timing: { kind: "after", afterSeconds: seconds },
          firstRunAt: now + seconds * 1000,
        };
      }
      case "at": {
        const at =
          typeof input.at === "number"
            ? input.at
            : typeof input.at === "string"
              ? Date.parse(input.at)
              : Number.NaN;
        if (!isSafeInteger(at)) {
          throw new ReminderError(
            "REMINDER_INVALID_TIMING",
            "\"at\" must be a Unix epoch millisecond value or a parseable date string.",
          );
        }
        if (at <= now) {
          throw new ReminderError(
            "REMINDER_NOT_FUTURE",
            "Reminder time must be strictly in the future.",
          );
        }
        return { timing: { kind: "at", at }, firstRunAt: at };
      }
      case "every": {
        const seconds = requireInteger(input.everySeconds, "every_seconds");
        if (seconds < MIN_EVERY_SECONDS) {
          throw new ReminderError(
            "REMINDER_INVALID_TIMING",
            `"every_seconds" must be at least ${MIN_EVERY_SECONDS}.`,
          );
        }
        return {
          timing: { kind: "every", everySeconds: seconds },
          firstRunAt: now + seconds * 1000,
        };
      }
      case "cron": {
        const expression =
          typeof input.expression === "string" ? input.expression.trim() : "";
        if (expression.length === 0) {
          throw new ReminderError(
            "REMINDER_INVALID_TIMING",
            "\"expression\" must be a five-field cron expression.",
          );
        }
        let firstRunAt: number;
        try {
          firstRunAt = nextCronRun(expression, new Date(now)).getTime();
        } catch (error) {
          throw new ReminderError(
            "REMINDER_INVALID_TIMING",
            `Invalid cron expression "${expression}".`,
            { cause: error },
          );
        }
        return { timing: { kind: "cron", expression }, firstRunAt };
      }
      default:
        throw new ReminderError(
          "REMINDER_INVALID_TIMING",
          "Reminder kind must be one of after, at, every, or cron.",
        );
    }
  }

  /** First occurrence strictly after `now`, or `null` for an exhausted one-shot. */
  private nextAfter(
    timing: ReminderTiming,
    scheduledAt: number,
    now: number,
  ): number | null {
    if (timing.kind === "after" || timing.kind === "at") return null;
    if (timing.kind === "every") {
      const interval = timing.everySeconds * 1000;
      let next = scheduledAt + interval;
      if (next <= now) {
        const missed = Math.floor((now - next) / interval) + 1;
        next += missed * interval;
      }
      return next;
    }
    return nextCronRun(timing.expression, new Date(now)).getTime();
  }

  /** Resume anchor: keep a still-future one-shot, otherwise advance recurrence. */
  private resumeNextRun(record: ReminderRecord, now: number): number {
    if (record.timing.kind === "after" || record.timing.kind === "at") {
      if (record.nextRunAt !== null && record.nextRunAt > now) {
        return record.nextRunAt;
      }
      throw new ReminderError(
        "REMINDER_NOT_FUTURE",
        `Reminder "${record.id}" is a one-shot whose time has passed and cannot be resumed.`,
      );
    }
    if (record.timing.kind === "every") {
      const interval = record.timing.everySeconds * 1000;
      let next = record.nextRunAt ?? record.createdAt + interval;
      if (next <= now) {
        const missed = Math.floor((now - next) / interval) + 1;
        next += missed * interval;
      }
      return next;
    }
    return nextCronRun(record.timing.expression, new Date(now)).getTime();
  }
}
