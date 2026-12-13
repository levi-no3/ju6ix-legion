/**
 * PTC (programmatic tool calling) vocabulary.
 *
 * A model-written JavaScript program runs against host async bindings and can
 * call tools directly instead of issuing one tool call per step.
 *
 * @module legion/ptc/types
 */

/** A lossless JSON value transferable across the program boundary. */
export type PtcJsonValue =
  | null
  | boolean
  | number
  | string
  | PtcJsonValue[]
  | { [key: string]: PtcJsonValue };

/** Program-visible typed rejection contract for one binding namespace. */
export interface PtcBindingErrorClass {
  name: string;
  memberNameProperty: string;
}

/** One host function exposed to the program as an async callable. */
export type PtcBindingFunction = (args: unknown) => Promise<unknown>;

/** A named group of binding functions exposed as one global object. */
export interface PtcBindingNamespace {
  global: string;
  functions: Record<string, PtcBindingFunction>;
  errorClass?: PtcBindingErrorClass;
}

/** Captured output fragment. */
export interface PtcOutput {
  type: "text";
  text: string;
}

/** Why a program failed. */
export type PtcFailureKind =
  | "exception"
  | "timeout"
  | "abort"
  | "invalid-output"
  | "output-limit"
  | "protocol";

/** Failure detail returned in {@link PtcRunResult}. */
export interface PtcRunFailure {
  kind: PtcFailureKind;
  message: string;
}

/** One program request. */
export interface PtcRunRequest {
  /** Async function body: top-level await and return are supported. */
  program: string;
  bindings: readonly PtcBindingNamespace[];
  /** Deadline in milliseconds; defaults to 30 seconds, null disables it. */
  timeoutMs?: number | null;
  /** Cancels the run. In-flight bindings are the caller's to settle. */
  signal?: AbortSignal;
  /** Discard the completion value instead of validating it. */
  discardCompletion?: boolean;
  /** Working directory advertised to bindings; not used by the VM itself. */
  cwd?: string;
}

/** Outcome of one run; failures are fields, not rejections. */
export interface PtcRunResult {
  value?: PtcJsonValue;
  output: PtcOutput[];
  outputTruncated?: boolean;
  error?: PtcRunFailure;
  durationMs: number;
}
