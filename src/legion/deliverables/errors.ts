/**
 * Typed failures raised while capturing or comparing workspace changes.
 *
 * @module legion/deliverables/errors
 */

import { HarnessError } from "../kernel/errors.js";
import type { WorkspaceChangesErrorCode } from "./types.js";

export class WorkspaceChangesError extends HarnessError<WorkspaceChangesErrorCode> {
  constructor(
    code: WorkspaceChangesErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = "WorkspaceChangesError";
  }
}
