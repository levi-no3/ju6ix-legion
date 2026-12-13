/**
 * LSP error values.
 *
 * @module legion/lsp/errors
 */

import { HarnessError } from "../kernel/errors.js";
import type { LspErrorCode } from "./types.js";

export class LspError extends HarnessError<LspErrorCode> {
  constructor(
    code: LspErrorCode,
    message: string,
    options: { cause?: unknown; details?: Record<string, unknown> } = {},
  ) {
    super(code, message, options);
    this.name = "LspError";
  }
}
