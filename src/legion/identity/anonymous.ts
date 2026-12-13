/**
 * Per-harness-home anonymous user id shared by telemetry and feedback.
 *
 * Reads and writes are synchronous so boot-time and command consumers can use
 * one API. The result is memoized per resolved file path: one process touches
 * the disk once, and a file deleted mid-run keeps the process's id until the
 * next launch.
 *
 * @module legion/identity/anonymous
 */

import { randomUUID as cryptoRandomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asAnonymousUserId, type AnonymousUserId } from "../kernel/brand.js";
import {
  ANONYMOUS_USER_ID_FILE_NAME,
  type AnonymousIdentity,
  type AnonymousUserIdOptions,
} from "./types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Process-lifetime memo keyed by resolved file path. */
const memo = new Map<string, AnonymousUserId>();

/**
 * Resolve the harness home without creating anything.
 * `JU6IX_HOME` wins over `HARNESS_HOME`; the default is `~/.ju6ix-legion`.
 */
export function harnessHome(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.JU6IX_HOME?.trim() || env.HARNESS_HOME?.trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), ".ju6ix-legion");
}

/** Absolute identity file for one harness home. */
export function anonymousUserIdFile(options: AnonymousUserIdOptions = {}): string {
  return path.join(
    options.home ?? harnessHome(options.env ?? process.env),
    ANONYMOUS_USER_ID_FILE_NAME,
  );
}

/** Read a valid persisted id from the file, or `undefined` when absent/corrupt. */
function readPersistedId(file: string): AnonymousUserId | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const value = text.trim();
  return UUID_PATTERN.test(value) ? asAnonymousUserId(value) : undefined;
}

function generateId(options: AnonymousUserIdOptions): AnonymousUserId {
  const generate = options.randomUUID ?? cryptoRandomUUID;
  const value = generate();
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new TypeError("anonymous user id generator must return a UUID string");
  }
  return asAnonymousUserId(value);
}

/**
 * Return the harness home's anonymous user id, creating and persisting one on
 * first use. A concurrent first launch is settled by an exclusive-create
 * write: the loser rereads the winner's id. Persistence is best-effort — a
 * write failure (read-only home) still returns a usable id for the current run.
 */
export function getOrCreateAnonymousIdentity(
  options: AnonymousUserIdOptions = {},
): AnonymousIdentity {
  const file = anonymousUserIdFile(options);
  const cached = memo.get(file);
  if (cached !== undefined) return { id: cached, file, created: false };

  let id = readPersistedId(file);
  let created = false;
  if (id === undefined) {
    const candidate = generateId(options);
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${candidate}\n`, { encoding: "utf8", flag: "wx" });
      id = candidate;
      created = true;
    } catch {
      // An exclusive-create refusal covers both a concurrent winner and a
      // pre-existing corrupt file: adopt a valid winner, otherwise overwrite.
      id = readPersistedId(file);
      if (id === undefined) {
        try {
          writeFileSync(file, `${candidate}\n`, "utf8");
        } catch {
          // An unwritable home only loses persistence; keep the in-memory id.
        }
        id = candidate;
        created = true;
      }
    }
  }
  memo.set(file, id);
  return { id, file, created };
}

/** Return the stable per-harness-home anonymous user id. */
export function getOrCreateAnonymousUserId(
  options: AnonymousUserIdOptions = {},
): AnonymousUserId {
  return getOrCreateAnonymousIdentity(options).id;
}

/** Drop the memo for one home (or every home) so the next read touches disk. */
export function clearAnonymousUserIdCache(home?: string): void {
  if (home === undefined) {
    memo.clear();
    return;
  }
  memo.delete(anonymousUserIdFile({ home }));
}
