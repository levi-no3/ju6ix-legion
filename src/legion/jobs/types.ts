import type { JobId } from "../kernel/brand.js";

export type { JobId };
export type JobStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
export type ScheduleKind = "once" | "interval" | "cron";

export interface JobRecord {
  id: JobId;
  name: string;
  status: JobStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  result?: unknown;
  error?: string;
  attempts: number;
}

export interface ScheduleRecord {
  id: string;
  name: string;
  kind: ScheduleKind;
  runAt?: number;
  intervalMs?: number;
  cron?: string;
  enabled: boolean;
  lastRunAt?: number;
  nextRunAt?: number;
  runs: number;
}

export type JobHandler = (job: JobRecord, signal: AbortSignal) => Promise<unknown> | unknown;
