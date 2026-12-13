/**
 * ACP errors and JSON-RPC code mapping.
 *
 * @module legion/acp/errors
 */

import { HarnessError } from "../kernel/errors.js";
import type { AcpErrorCode } from "./types.js";

const RPC_CODES: Readonly<Record<AcpErrorCode, number>> = {
  ACP_INVALID_REQUEST: -32600,
  ACP_INVALID_PARAMS: -32602,
  ACP_METHOD_NOT_FOUND: -32601,
  ACP_MALFORMED_MESSAGE: -32700,
  ACP_MESSAGE_TOO_LARGE: -32600,
  ACP_SESSION_NOT_FOUND: -32001,
  ACP_SESSION_BUSY: -32002,
  ACP_PROMPT_FAILED: -32603,
  ACP_NOT_SUPPORTED: -32003,
};

export class AcpError extends HarnessError<AcpErrorCode> {
  readonly rpcCode: number;

  constructor(
    code: AcpErrorCode,
    message: string,
    options: { cause?: unknown; details?: Record<string, unknown> } = {},
  ) {
    super(code, message, options);
    this.name = "AcpError";
    this.rpcCode = RPC_CODES[code];
  }
}

/** JSON-RPC error body for any thrown value. */
export function acpErrorBody(error: unknown): { code: number; message: string; data?: Record<string, unknown> } {
  if (error instanceof AcpError) {
    return {
      code: error.rpcCode,
      message: error.message,
      ...(error.details === undefined ? {} : { data: { ...error.details } }),
    };
  }
  if (error instanceof Error) {
    return { code: -32603, message: error.message };
  }
  return { code: -32603, message: String(error) };
}
