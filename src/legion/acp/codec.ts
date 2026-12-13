/**
 * Newline-delimited JSON framing for ACP stdio.
 *
 * @module legion/acp/codec
 */

import { Buffer } from "node:buffer";
import { AcpError } from "./errors.js";

const DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const NEWLINE = 0x0a;

export interface AcpDecoderOptions {
  /** Largest single line; defaults to 32 MiB. */
  maxMessageBytes?: number;
}

/** Encode one message as a single JSON line. */
export function encodeAcpMessage(message: unknown): string {
  try {
    return `${JSON.stringify(message)}\n`;
  } catch (error) {
    throw new AcpError("ACP_INVALID_PARAMS", "ACP message is not JSON-serializable.", { cause: error });
  }
}

/** Incremental NDJSON decoder tolerant of arbitrary chunk boundaries. */
export class AcpMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxMessageBytes: number;

  constructor(options: AcpDecoderOptions = {}) {
    const maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1) {
      throw new TypeError("maxMessageBytes must be a positive safe integer.");
    }
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Buffer | string): unknown[] {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    if (bytes.length > 0) {
      this.buffer = this.buffer.length === 0 ? bytes : Buffer.concat([this.buffer, bytes]);
    }
    const messages: unknown[] = [];
    for (;;) {
      const newline = this.buffer.indexOf(NEWLINE);
      if (newline < 0) {
        if (this.buffer.length > this.maxMessageBytes) {
          throw new AcpError(
            "ACP_MESSAGE_TOO_LARGE",
            `ACP line exceeds the ${this.maxMessageBytes}-byte cap.`,
          );
        }
        break;
      }
      const line = this.buffer.subarray(0, newline).toString("utf8").replace(/\r$/, "");
      this.buffer = this.buffer.subarray(newline + 1);
      if (line.trim() === "") continue;
      if (Buffer.byteLength(line, "utf8") > this.maxMessageBytes) {
        throw new AcpError(
          "ACP_MESSAGE_TOO_LARGE",
          `ACP line exceeds the ${this.maxMessageBytes}-byte cap.`,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line) as unknown;
      } catch (error) {
        throw new AcpError("ACP_MALFORMED_MESSAGE", "ACP line is not valid JSON.", { cause: error });
      }
      messages.push(parsed);
    }
    return messages;
  }

  get bufferedBytes(): number {
    return this.buffer.length;
  }
}
