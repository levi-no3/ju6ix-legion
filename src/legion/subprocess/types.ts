/**
 * Shell environment and subprocess vocabulary.
 *
 * @module legion/subprocess/types
 */

/** Prefix reserved for Legion-managed child environment facts. */
export const LEGION_ENV_PREFIX = "JU6IX_" as const;

/** One trusted variable contributed to model shell calls. */
export interface ShellEnvVariable {
  description: string;
}

/** Context available while resolving contributor values. */
export interface ShellEnvExecution {
  sessionId?: string;
  cwd?: string;
}

/** A plugin contribution to the managed child environment. */
export interface ShellEnvContributor {
  /** Stable contributor name. */
  name: string;
  /** Complete set of keys this contributor may return. */
  variables: Readonly<Record<string, ShellEnvVariable>>;
  /** Resolve available values for one execution. */
  resolve(execution: ShellEnvExecution): Readonly<Record<string, string | undefined>>;
}

/** Enumerable declaration returned by the registry. */
export interface ShellEnvVariableInfo extends ShellEnvVariable {
  key: string;
  contributor: string;
}

/** Options for {@link ShellEnvRegistry}. */
export interface ShellEnvOptions {
  /** Managed key prefix; defaults to `JU6IX_`. */
  prefix?: string;
  /** Legion home exposed as `JU6IX_HOME`. */
  home?: string;
}

/** One fully specified subprocess request. */
export interface SubprocessRequest {
  /** Executable and arguments; never interpreted by a shell. */
  argv: readonly string[];
  /** Working directory; defaults to the process cwd. */
  cwd?: string;
  /**
   * Extra environment entries merged after the credential scrub. An
   * `undefined` value removes an ambient entry.
   */
  env?: NodeJS.ProcessEnv;
  /** Text written to stdin before it closes. */
  stdin?: string;
  /** Deadline in milliseconds; defaults to the service option. */
  timeoutMs?: number;
  /** Per-stream captured byte cap; defaults to the service option. */
  maxOutputBytes?: number;
  /** Cancels the process. */
  signal?: AbortSignal;
  /** Grace period between the graceful and forced kill; defaults to 500 ms. */
  graceMs?: number;
}

/** Collected result of one completed process. */
export interface SubprocessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  /** Terminating signal requested by the service, when any. */
  terminatedBy?: NodeJS.Signals;
}

/** One running process. */
export interface SubprocessHandle {
  readonly pid: number | undefined;
  readonly done: Promise<SubprocessResult>;
  /** Write to stdin when the request supplied no fixed input. */
  write(text: string): void;
  /** Close stdin without terminating the process. */
  endInput(): void;
  /** Begin termination; idempotent. */
  terminate(signal?: NodeJS.Signals): void;
}

/** Options for {@link SubprocessService}. */
export interface SubprocessServiceOptions {
  /** Default deadline; defaults to 120 seconds. */
  timeoutMs?: number;
  /** Default per-stream cap; defaults to 1 MiB. */
  maxOutputBytes?: number;
  /** Sensitive-name pattern override; tests only. */
  sensitivePattern?: RegExp;
}
