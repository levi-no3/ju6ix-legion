export const DEFAULT_MAX_WEBHOOK_BYTES = 1_000_000;

/** HTTP-shaped body intake failure whose message is safe to return. */
export class WebhookBodyError extends Error {
  override readonly name = "WebhookBodyError";

  constructor(
    readonly status: 400 | 413,
    message: string,
  ) {
    super(message);
  }
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  throw new WebhookBodyError(400, "webhook body stream produced a non-byte chunk");
}

/**
 * Read one request body as exact bounded bytes.
 * @throws {WebhookBodyError} status 400 for a malformed stream, 413 when the body is too large.
 */
export async function readBoundedWebhookBody(
  source: AsyncIterable<unknown>,
  maxBytes = DEFAULT_MAX_WEBHOOK_BYTES,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new TypeError("maxBytes must be a positive safe integer");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of source) {
    const buffer = toBuffer(chunk);
    size += buffer.byteLength;
    if (size > maxBytes) {
      throw new WebhookBodyError(413, "webhook body exceeds the maximum size");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}

/** Read and parse one bounded JSON body. */
export async function readWebhookJson<T = unknown>(
  source: AsyncIterable<unknown>,
  maxBytes = DEFAULT_MAX_WEBHOOK_BYTES,
): Promise<T> {
  const body = await readBoundedWebhookBody(source, maxBytes);
  try {
    return JSON.parse(body.toString("utf8")) as T;
  } catch {
    throw new WebhookBodyError(400, "webhook body is not valid JSON");
  }
}
