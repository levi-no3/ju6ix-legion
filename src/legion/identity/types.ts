/**
 * Anonymous identity types.
 *
 * The id is scoped to one harness home, not the machine: every process sharing
 * the same home reports the same id, and deleting the file mints a fresh
 * identity on the next launch. It is never derived from the hostname, network
 * address, git remote, or any other identifying source.
 *
 * @module legion/identity/types
 */

import type { AnonymousUserId } from "../kernel/brand.js";

export type { AnonymousUserId } from "../kernel/brand.js";

/** File inside the harness home storing the id: a bare UUID line, no wrapper format. */
export const ANONYMOUS_USER_ID_FILE_NAME = ".anonymous-user-id";

/** Ambient hooks for locating and generating the id; every field has a default. */
export interface AnonymousUserIdOptions {
  /** Environment consulted for `JU6IX_HOME` / `HARNESS_HOME`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Explicit harness home override; wins over the environment. */
  home?: string;
  /** UUID generator; defaults to `crypto.randomUUID` (test hook). */
  randomUUID?: () => string;
}

/** Result of resolving (and possibly minting) one identity. */
export interface AnonymousIdentity {
  id: AnonymousUserId;
  /** Absolute file backing the identity. */
  file: string;
  /** Whether this call created the persisted id. */
  created: boolean;
}
