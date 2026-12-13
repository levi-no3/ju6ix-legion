import { hmacSha256Hex, safeEqual } from "../kernel/crypto.js";

/**
 * Compute the GitHub-compatible `sha256=<hex>` signature for one body.
 */
export function computeWebhookSignature(
  secret: string,
  body: string | Buffer | Uint8Array,
): string {
  if (!secret) throw new TypeError("webhook secret must be a non-empty string");
  return `sha256=${hmacSha256Hex(secret, body)}`;
}

/**
 * Verify a GitHub-compatible `sha256=<hex>` signature in constant time.
 * Returns false for missing, malformed, or mismatched signatures.
 */
export function verifyWebhookSignature(
  secret: string,
  body: string | Buffer | Uint8Array,
  signatureHeader: string | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(signatureHeader.trim());
  if (!match) return false;
  return safeEqual(hmacSha256Hex(secret, body), match[1].toLowerCase());
}
