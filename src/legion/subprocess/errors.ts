/**
 * Typed subprocess failures.
 *
 * @module legion/subprocess/errors
 */

import { HarnessError } from "../kernel/errors.js";

export type SubprocessErrorCode =
  | "SUBPROCESS_SPAWN_FAILED"
  | "SUBPROCESS_INVALID_ARGUMENT";

export class SubprocessError extends HarnessError<SubprocessErrorCode> {
  constructor(
    code: SubprocessErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = "SubprocessError";
  }
}
