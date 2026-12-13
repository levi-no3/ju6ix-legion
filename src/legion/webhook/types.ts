/** One authenticated and parsed provider delivery. */
export interface WebhookDelivery<K extends string = string> {
  /** Provider family such as `github`. */
  kind: K;
  /** Configured adapter instance such as `primary-github`. */
  source: string;
  /** Provider delivery identifier, used for diagnostics and deduplication. */
  deliveryId: string;
  /** Provider-normalized JSON payload. */
  event: unknown;
  /** Host receipt time in Unix epoch milliseconds. */
  receivedAt: number;
}

/** Trusted code that reacts to one verified delivery. */
export interface WebhookRule<K extends string = string> {
  /** Unique diagnostic identity. */
  id: string;
  /** Provider kind this rule receives. */
  kind: K;
  /** Run arbitrary trusted code after a delivery is verified. */
  run(
    delivery: Readonly<WebhookDelivery<K>>,
    signal: AbortSignal,
  ): unknown | Promise<unknown>;
}

function assertNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`webhook delivery ${field} must be a non-empty string`);
  }
}

/**
 * Validate and snapshot one delivery before it is shared across rules.
 * The payload must be lossless JSON so every rule sees the same data.
 */
export function validateWebhookDelivery<K extends string>(
  delivery: WebhookDelivery<K>,
): Readonly<WebhookDelivery<K>> {
  if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) {
    throw new TypeError("webhook delivery must be an object");
  }
  assertNonEmptyString(delivery.kind, "kind");
  assertNonEmptyString(delivery.source, "source");
  assertNonEmptyString(delivery.deliveryId, "delivery id");
  if (!Number.isSafeInteger(delivery.receivedAt) || delivery.receivedAt < 0) {
    throw new TypeError("webhook delivery receivedAt must be a non-negative safe integer");
  }
  if (delivery.event === undefined) {
    throw new TypeError("webhook delivery event is required");
  }
  try {
    const serialized = JSON.stringify(delivery.event);
    if (serialized === undefined) {
      throw new TypeError("webhook delivery event must be lossless JSON");
    }
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("webhook delivery event must be lossless JSON");
  }
  return Object.freeze({ ...delivery });
}
