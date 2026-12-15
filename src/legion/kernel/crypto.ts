/**
 * Identifier and hashing helpers built on `node:crypto`.
 *
 * Adapted from MIT-licensed upstream code. See THIRD_PARTY_NOTICES.md for
 * attribution.
 *
 * @module legion/kernel/crypto
 */

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** RFC 4122 v4 UUID. */
export function randomUuid(): string {
  return randomUUID();
}

/** A short, URL-safe random identifier (base62). */
export function shortId(bytes = 8): string {
  const buffer = randomBytes(Math.max(1, bytes));
  let output = "";
  for (const byte of buffer) output += BASE62[byte % BASE62.length];
  return output.slice(0, Math.max(1, Math.ceil(bytes * 1.25)));
}

/** A short id safe for file names. */
export function fileSafeId(bytes = 8): string {
  return shortId(bytes).replace(/[^A-Za-z0-9_-]/g, "");
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function sha1Hex(input: string | Uint8Array): string {
  return createHash("sha1").update(input).digest("hex");
}

export function hmacSha256Hex(secret: string | Uint8Array, input: string | Uint8Array): string {
  return createHmac("sha256", secret).update(input).digest("hex");
}

/** Constant-time comparison of two hex/base64 digests of equal length. */
export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
