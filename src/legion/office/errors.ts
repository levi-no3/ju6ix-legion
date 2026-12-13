/**
 * Typed Office failures.
 *
 * @module legion/office/errors
 */

import { HarnessError } from "../kernel/errors.js";
import type { OfficeErrorCode } from "./types.js";

export class OfficeError extends HarnessError<OfficeErrorCode> {
  constructor(
    code: OfficeErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = "OfficeError";
  }
}
