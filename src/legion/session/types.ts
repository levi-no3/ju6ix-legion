import { brand, type Branded, type SessionId } from "../kernel/brand.js";

export const SESSION_FORMAT_VERSION = 1 as const;

export type SessionSeq = Branded<number, "SessionSeq">;

export function asSessionSeq(value: number): SessionSeq {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`SessionSeq must be a non-negative safe integer, got ${String(value)}`);
  }
  return brand(value);
}

export interface SessionHeader {
  version: typeof SESSION_FORMAT_VERSION;
  id: SessionId;
  createdAt: number;
  cwd?: string;
  title?: string;
  parentSession?: SessionId;
  isSeeded?: boolean;
}

export interface SessionEvent<T = unknown> {
  seq: number;
  time: number;
  type: string;
  data: T;
}

export interface SessionCreatedOptions {
  cwd?: string;
  title?: string;
  id?: SessionId;
  now?: number;
  parentSession?: SessionId;
  isSeeded?: boolean;
}

export interface SessionEventPayloadMap {
  "user/message": unknown;
  "assistant/message": unknown;
  "tool/result": unknown;
  "session/title": { title: string };
  [type: string]: unknown;
}

export function isSessionEvent(value: unknown): value is SessionEvent {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(record.seq) &&
    (record.seq as number) >= 0 &&
    typeof record.time === "number" &&
    typeof record.type === "string" &&
    record.type.length > 0
  );
}
