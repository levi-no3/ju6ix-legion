/**
 * LSP base protocol framing.
 *
 * Messages are ASCII headers terminated by `\r\n\r\n` followed by a
 * `Content-Length`-sized UTF-8 JSON body. The decoder tolerates arbitrary
 * chunk boundaries and rejects unsupported transport encodings.
 *
 * @module legion/lsp/codec
 */

import { Buffer } from "node:buffer";
import { LspError } from "./errors.js";

const HEADER_END = Buffer.from("\r\n\r\n", "ascii");
const MAX_HEADER_BYTES = 16 * 1024;
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export interface LspDecoderOptions {
  /** Largest accepted body; defaults to 16 MiB. */
  maxMessageBytes?: number;
}

/** Encode one JSON-RPC message with Content-Length framing. */
export function encodeLspMessage(message: unknown): Buffer {
  let body: Buffer;
  try {
    body = Buffer.from(JSON.stringify(message), "utf8");
  } catch (error) {
    throw new LspError("LSP_PROTOCOL_ERROR", "LSP message is not JSON-serializable.", { cause: error });
  }
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"),
    body,
  ]);
}

function parseHeaders(text: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of text.split("\r\n")) {
    if (line.trim() === "") continue;
    const separator = line.indexOf(":");
    if (separator <= 0) {
      throw new LspError("LSP_PROTOCOL_ERROR", `Malformed LSP header line "${line}".`);
    }
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    headers.set(name, value);
  }
  return headers;
}

/**
 * Incremental decoder. `push` returns every complete message now available.
 */
export class LspMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxMessageBytes: number;

  constructor(options: LspDecoderOptions = {}) {
    const maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1) {
      throw new TypeError("maxMessageBytes must be a positive safe integer.");
    }
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Buffer): unknown[] {
    if (chunk.length > 0) {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    }
    const messages: unknown[] = [];
    for (;;) {
      const headerEnd = this.buffer.indexOf(HEADER_END);
      if (headerEnd < 0) {
        if (this.buffer.length > MAX_HEADER_BYTES) {
          throw new LspError(
            "LSP_PROTOCOL_ERROR",
            `LSP header exceeds ${MAX_HEADER_BYTES} bytes without a terminator.`,
          );
        }
        break;
      }
      const headers = parseHeaders(this.buffer.subarray(0, headerEnd).toString("ascii"));
      const encoding = headers.get("transfer-encoding");
      if (encoding !== undefined && encoding.toLowerCase() !== "identity") {
        throw new LspError(
          "LSP_UNSUPPORTED_ENCODING",
          `Unsupported Transfer-Encoding "${encoding}"; only Content-Length framing is accepted.`,
        );
      }
      const declared = headers.get("content-length");
      if (declared === undefined) {
        throw new LspError("LSP_PROTOCOL_ERROR", "LSP message has no Content-Length header.");
      }
      if (!/^\d+$/.test(declared)) {
        throw new LspError("LSP_PROTOCOL_ERROR", `Invalid Content-Length "${declared}".`);
      }
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length > this.maxMessageBytes) {
        throw new LspError(
          "LSP_MESSAGE_TOO_LARGE",
          `LSP message of ${declared} bytes exceeds the ${this.maxMessageBytes}-byte cap.`,
        );
      }
      const bodyStart = headerEnd + HEADER_END.length;
      if (this.buffer.length < bodyStart + length) break;
      const body = this.buffer.subarray(bodyStart, bodyStart + length);
      this.buffer = this.buffer.subarray(bodyStart + length);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body.toString("utf8")) as unknown;
      } catch (error) {
        throw new LspError("LSP_MALFORMED_RESPONSE", "LSP body is not valid JSON.", { cause: error });
      }
      messages.push(parsed);
    }
    return messages;
  }

  /** Bytes held for the next message; used by diagnostics. */
  get bufferedBytes(): number {
    return this.buffer.length;
  }
}
