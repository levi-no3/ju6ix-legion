import { migrateLegacySession } from "./legacy.js";
import type { MigratedLegacySession } from "./legacy.js";
import { SESSION_FORMAT_VERSION } from "./types.js";
import type { SessionEvent, SessionHeader } from "./types.js";

export interface SessionSnapshotV1 {
  version: typeof SESSION_FORMAT_VERSION;
  header: SessionHeader;
  events: readonly SessionEvent[];
}

function isSnapshotV1(value: unknown): value is SessionSnapshotV1 {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.version === 1 && Boolean(record.header) && Array.isArray(record.events);
}

export function migrateSessionSnapshot(raw: unknown): MigratedLegacySession {
  if (isSnapshotV1(raw)) {
    const header = raw.header;
    if (header.version !== SESSION_FORMAT_VERSION) {
      throw new Error(`Unsupported session header version ${header.version}.`);
    }
    return { header, events: [...raw.events] };
  }
  if (raw && typeof raw === "object" && Array.isArray((raw as { messages?: unknown }).messages)) {
    return migrateLegacySession(raw);
  }
  throw new Error("Session snapshot is neither version 1 nor a legacy message session.");
}
