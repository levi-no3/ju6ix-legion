/**
 * Local subprocess execution.
 *
 * Commands are spawned without a shell, credential-shaped ambient variables
 * are scrubbed, output is retained as a bounded tail, and deadlines terminate
 * the whole process tree where the platform permits it.
 *
 * @module legion/subprocess/service
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { SubprocessError } from "./errors.js";
import { scrubbedParentEnv } from "./shell-env.js";
import type {
  SubprocessHandle,
  SubprocessRequest,
  SubprocessResult,
  SubprocessServiceOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT = 1024 * 1024;
const DEFAULT_GRACE_MS = 500;

class TailCollector {
  private readonly chunks: Buffer[] = [];
  private retained = 0;
  private total = 0;

  constructor(private readonly cap: number) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    this.chunks.push(chunk);
    this.retained += chunk.length;
    while (this.retained > this.cap * 4 && this.chunks.length > 1) {
      const removed = this.chunks.shift();
      if (removed !== undefined) this.retained -= removed.length;
    }
  }

  get truncated(): boolean {
    return this.total > this.cap;
  }

  text(): string {
    const joined = Buffer.concat(this.chunks);
    return joined.subarray(Math.max(0, joined.length - this.cap)).toString("utf8");
  }
}

function validateRequest(request: SubprocessRequest): void {
  if (!Array.isArray(request.argv) || request.argv.length === 0 || request.argv[0].trim().length === 0) {
    throw new SubprocessError("SUBPROCESS_INVALID_ARGUMENT", "argv must contain an executable.");
  }
  if (request.argv.some((part) => part.includes("\0"))) {
    throw new SubprocessError("SUBPROCESS_INVALID_ARGUMENT", "argv must not contain NUL bytes.");
  }
}

export class SubprocessService extends Service {
  static provide = "subprocess";

  private readonly defaultTimeout: number;
  private readonly defaultMaxOutput: number;
  private readonly sensitivePattern: RegExp | undefined;
  private readonly active = new Set<ChildProcessWithoutNullStreams>();

  constructor(ctx: Context, options: SubprocessServiceOptions = {}) {
    super(ctx);
    this.defaultTimeout = positive(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs");
    this.defaultMaxOutput = positive(options.maxOutputBytes, DEFAULT_MAX_OUTPUT, "maxOutputBytes");
    this.sensitivePattern = options.sensitivePattern;
  }

  /** Start a process and return its handle immediately. */
  spawn(request: SubprocessRequest): SubprocessHandle {
    validateRequest(request);
    const timeoutMs = positive(request.timeoutMs, this.defaultTimeout, "timeoutMs");
    const maxOutput = positive(request.maxOutputBytes, this.defaultMaxOutput, "maxOutputBytes");
    const graceMs = positive(request.graceMs, DEFAULT_GRACE_MS, "graceMs");
    const started = Date.now();
    const stdout = new TailCollector(maxOutput);
    const stderr = new TailCollector(maxOutput);
    let timedOut = false;
    let aborted = false;
    let terminatedBy: NodeJS.Signals | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let settled = false;

    const env = scrubbedParentEnv(request.env, {
      ...(this.sensitivePattern === undefined ? {} : { sensitivePattern: this.sensitivePattern }),
    });
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(request.argv[0], request.argv.slice(1), {
        cwd: request.cwd === undefined ? undefined : request.cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      throw new SubprocessError("SUBPROCESS_SPAWN_FAILED", `Could not spawn "${request.argv[0]}".`, { cause: error });
    }
    this.active.add(child);

    const killTree = (signal: NodeJS.Signals): void => {
      const pid = child.pid;
      if (pid === undefined || child.exitCode !== null) return;
      terminatedBy = signal;
      try {
        if (process.platform === "win32") {
          const force = signal === "SIGKILL";
          spawn("taskkill", ["/pid", String(pid), "/T", ...(force ? ["/F"] : [])], {
            windowsHide: true,
            stdio: "ignore",
          }).unref();
        } else {
          process.kill(-pid, signal);
        }
      } catch {
        try {
          child.kill(signal);
        } catch {
          // The process may already be gone.
        }
      }
    };

    const terminate = (signal: NodeJS.Signals = "SIGTERM"): void => {
      if (settled) return;
      killTree(signal);
      if (signal !== "SIGKILL" && killTimer === undefined) {
        killTimer = setTimeout(() => killTree("SIGKILL"), graceMs);
        killTimer.unref?.();
      }
    };

    const onAbort = (): void => {
      aborted = true;
      terminate();
    };
    if (request.signal !== undefined) {
      if (request.signal.aborted) onAbort();
      else request.signal.addEventListener("abort", onAbort, { once: true });
    }

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stdin.on("error", () => {
      // EPIPE after a fast exit is not a service failure.
    });

    if (request.stdin !== undefined) {
      child.stdin.end(request.stdin);
    }

    const done = new Promise<SubprocessResult>((resolve, reject) => {
      let spawnError: Error | undefined;
      child.once("error", (error) => {
        spawnError = error;
      });
      child.once("close", (code, signal) => {
        settled = true;
        this.active.delete(child);
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        if (killTimer !== undefined) clearTimeout(killTimer);
        request.signal?.removeEventListener("abort", onAbort);
        if (spawnError !== undefined) {
          reject(
            new SubprocessError(
              "SUBPROCESS_SPAWN_FAILED",
              `Could not run "${request.argv[0]}": ${spawnError.message}`,
              { cause: spawnError },
            ),
          );
          return;
        }
        resolve({
          exitCode: code,
          signal,
          stdout: stdout.text(),
          stderr: stderr.text(),
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
          timedOut,
          aborted,
          durationMs: Date.now() - started,
          ...(terminatedBy === undefined ? {} : { terminatedBy }),
        });
      });
    });

    return {
      pid: child.pid,
      done,
      write(text: string): void {
        if (!child.stdin.destroyed) child.stdin.write(text);
      },
      endInput(): void {
        if (!child.stdin.destroyed) child.stdin.end();
      },
      terminate,
    };
  }

  /** Run one process to completion. */
  async run(request: SubprocessRequest): Promise<SubprocessResult> {
    const handle = this.spawn(request);
    if (request.stdin === undefined) handle.endInput();
    return handle.done;
  }

  async dispose(): Promise<void> {
    for (const child of this.active) {
      try {
        if (process.platform === "win32" && child.pid !== undefined) {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          }).unref();
        } else if (child.pid !== undefined) {
          process.kill(-child.pid, "SIGTERM");
        }
      } catch {
        // Already exited.
      }
    }
  }
}

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new SubprocessError("SUBPROCESS_INVALID_ARGUMENT", `${name} must be positive.`);
  }
  return Math.floor(value);
}
