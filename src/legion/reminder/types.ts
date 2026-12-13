/**
 * Durable reminder types.
 *
 * A reminder is a stored instruction that is delivered back to a session when
 * its time arrives. Reminders belong to the harness, not to the session that
 * created them, so they survive session teardown and are shared across the
 * workspace. Persistence is optional and supplied by the host.
 *
 * @module legion/reminder/types
 */

import type { ReminderId, SessionId } from "../kernel/brand.js";
import { HarnessError } from "../kernel/errors.js";

export type { ReminderId } from "../kernel/brand.js";

/** Supported reminder timing families. */
export type ReminderKind = "after" | "at" | "every" | "cron";

/** One-shot reminder created from a positive delay. */
export interface AfterTiming {
  kind: "after";
  /** Positive delay in seconds, measured from creation. */
  afterSeconds: number;
}

/** One-shot reminder anchored to an absolute instant. */
export interface AtTiming {
  kind: "at";
  /** Absolute target as Unix epoch milliseconds. */
  at: number;
}

/** Fixed-rate recurring reminder. */
export interface EveryTiming {
  kind: "every";
  /** Positive interval in seconds; never below one minute. */
  everySeconds: number;
}

/** Wall-clock recurring reminder driven by a five-field cron expression. */
export interface CronTiming {
  kind: "cron";
  /** Canonical five-field cron expression: minute hour dom month dow. */
  expression: string;
}

/** Normalized stored timing. */
export type ReminderTiming = AfterTiming | AtTiming | EveryTiming | CronTiming;

/** Timing accepted at creation and update time. `at` also accepts ISO dates. */
export type ReminderTimingInput =
  | { kind: "after"; afterSeconds: number }
  | { kind: "at"; at: number | string }
  | { kind: "every"; everySeconds: number }
  | { kind: "cron"; expression: string };

/** Only active reminders deliver; paused ones keep their schedule; ended ones fired. */
export type ReminderStatus = "active" | "paused" | "ended";

/** One durable reminder. */
export interface ReminderRecord {
  id: ReminderId;
  /** Trimmed display name, at most {@link MAX_TITLE_LENGTH} characters. */
  title: string;
  /** Trimmed instruction delivered when the reminder fires. */
  prompt: string;
  timing: ReminderTiming;
  /** Delivery target; absent means the creating session (or the host default). */
  sessionId?: SessionId;
  status: ReminderStatus;
  /** Compare-and-set revision; incremented by every material edit. */
  revision: number;
  createdAt: number;
  /** Time of the most recent material edit, not of a delivery. */
  updatedAt: number;
  /** Next occurrence in epoch milliseconds, or `null` once a one-shot ended. */
  nextRunAt: number | null;
  /** Time of the most recent delivery. */
  lastRunAt?: number;
  /** Number of successful deliveries recorded for this reminder. */
  deliveries: number;
}

/** One acknowledged delivery of a reminder. */
export interface ReminderDelivery {
  reminderId: ReminderId;
  title: string;
  /** Occurrence the delivery belongs to. */
  scheduledAt: number;
  deliveredAt: number;
  sessionId?: SessionId;
  /** Prompt snapshot at delivery time. */
  prompt: string;
}

/** Creation request. */
export interface ReminderCreateInput {
  title: string;
  prompt: string;
  timing: ReminderTimingInput;
  sessionId?: SessionId;
}

/** Fields changed together by one edit; omitted fields keep their value. */
export interface ReminderPatch {
  title?: string;
  prompt?: string;
  timing?: ReminderTimingInput;
  /** `null` clears the explicit target. */
  sessionId?: SessionId | null;
  /** `false` pauses an active reminder; `true` resumes a paused one. */
  active?: boolean;
}

/** Bounded reminder listing. */
export interface ReminderFilter {
  status?: ReminderStatus;
  sessionId?: SessionId;
  /** Defaults to 100, capped at 500. */
  limit?: number;
}

/** Stable failure codes for reminder operations. */
export type ReminderErrorCode =
  | "REMINDER_NOT_FOUND"
  | "REMINDER_CONFLICT"
  | "REMINDER_INVALID_TITLE"
  | "REMINDER_INVALID_PROMPT"
  | "REMINDER_INVALID_TIMING"
  | "REMINDER_NOT_FUTURE"
  | "REMINDER_ENDED"
  | "REMINDER_STATE_INVALID";

/** Typed reminder failure. */
export class ReminderError extends HarnessError<ReminderErrorCode> {
  constructor(code: ReminderErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options);
    this.name = "ReminderError";
  }
}

/** Maximum accepted title length. */
export const MAX_REMINDER_TITLE_LENGTH = 120;

/** Maximum accepted prompt length. */
export const MAX_REMINDER_PROMPT_LENGTH = 20_000;

/** Minimum fixed-rate interval, matching the reference schedule rules. */
export const MIN_EVERY_SECONDS = 60;

/** Default number of retained delivery records per reminder. */
export const DEFAULT_MAX_DELIVERIES = 200;
