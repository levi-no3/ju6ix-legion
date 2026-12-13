/**
 * Account errors with stable, safe codes.
 *
 * @module legion/account/errors
 */

import { HarnessError } from "../kernel/errors.js";
import type { AccountErrorCode } from "./types.js";

export class AccountError extends HarnessError<AccountErrorCode> {
  constructor(
    code: AccountErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = "AccountError";
  }
}
