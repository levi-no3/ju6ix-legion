/**
 * One LSP server connection over stdio.
 *
 * The client owns framing, request correlation, timeouts, cancellation, and
 * the few server-to-client requests a minimal editor must answer. It does not
 * know about Legion sessions or tools.
 *
 * @module legion/lsp/client
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Buffer } from "node:buffer";
import { scrubbedParentEnv } from "../subprocess/index.js";
import { LspMessageDecoder, encodeLspMessage } from "./codec.js";
import { LspError } from "./errors.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_SHUTDOWN_MS = 500;

export interface LspClientOptions {
  /** Executable and arguments; never interpreted by a shell. */
  command: readonly string[];
  /** Working directory for the server process. */
  cwd?: string;
  /** Extra environment entries after the credential scrub. */
  env?: NodeJS.ProcessEnv;
  /** Default request timeout; defaults to 10 seconds. */
  requestTimeoutMs?: number;
  /** Largest decoded message; defaults to 16 MiB. */
  maxMessageBytes?: number;
}

export interface LspClientRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type LspNotificationListener = (method: string, params: unknown) => void;

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer: NodeJS.Timeout;
  cleanup(): void;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new TypeError(`${name} must be a positive safe integer.`);
  }
  return resolved;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A single stdio JSON-RPC connection to a language server. */
export class LspClient {
  private readonly command: readonly string[];
  private readonly cwd: string | undefined;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly requestTimeoutMs: number;
  private readonly decoder: LspMessageDecoder;
  private child: ChildProcessWithoutNullStreams | undefined;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly notificationListeners = new Set<LspNotificationListener>();
  private nextId = 1;
  private closed = false;
  private exitError: LspError | undefined;

  constructor(options: LspClientOptions) {
    if (!Array.isArray(options.command) || options.command.length === 0) {
      throw new LspError("LSP_INVALID_PROVIDER", "An LSP client needs a non-empty command.");
    }
    if (options.command.some((part) => typeof part !== "string" || part.trim() === "")) {
      throw new LspError("LSP_INVALID_PROVIDER", "Every LSP command part must be a non-empty string.");
    }
    this.command = [...options.command];
    this.cwd = options.cwd;
    this.env = options.env;
    this.requestTimeoutMs = positiveInteger(options.requestTimeoutMs, DEFAULT_TIMEOUT_MS, "requestTimeoutMs");
    this.decoder = new LspMessageDecoder({ maxMessageBytes: options.maxMessageBytes });
  }

  /** True once a child was spawned and has not closed. */
  get running(): boolean {
    return this.child !== undefined && !this.closed;
  }

  /** Spawn the server. Call {@link request} with `initialize` next. */
  start(): void {
    if (this.child !== undefined) {
      throw new LspError("LSP_CONFLICT", "This LSP client was already started.");
    }
    this.closed = false;
    this.exitError = undefined;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.command[0], this.command.slice(1), {
        cwd: this.cwd === undefined ? undefined : this.cwd,
        env: scrubbedParentEnv(this.env ?? {}),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      throw new LspError("LSP_SPAWN_FAILED", `Could not spawn "${this.command[0]}".`, { cause: error });
    }
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    // Stderr is drained so a chatty server cannot block its pipe.
    child.stderr.on("data", () => undefined);
    child.stdin.on("error", () => {
      // EPIPE after a fast exit is not a client failure.
    });
    child.once("error", (error) => {
      this.failAll(
        new LspError("LSP_SPAWN_FAILED", `LSP server "${this.command[0]}" failed: ${error.message}`, {
          cause: error,
        }),
      );
    });
    child.once("close", (code, signal) => {
      this.closed = true;
      const detail = signal === null ? `code ${code ?? "null"}` : `signal ${signal}`;
      this.exitError = new LspError("LSP_SERVER_EXITED", `LSP server exited with ${detail}.`);
      this.failAll(this.exitError);
    });
  }

  /** Send one request and await its result. */
  request<T = unknown>(
    method: string,
    params: unknown,
    options: LspClientRequestOptions = {},
  ): Promise<T> {
    if (!this.running) {
      return Promise.reject(
        this.exitError ?? new LspError("LSP_UNAVAILABLE", "The LSP server is not running."),
      );
    }
    const id = this.nextId;
    this.nextId += 1;
    const timeoutMs = positiveInteger(options.timeoutMs, this.requestTimeoutMs, "timeoutMs");
    return new Promise<T>((resolve, reject) => {
      const signal = options.signal;
      const onAbort = (): void => {
        this.pending.delete(id);
        cleanup();
        reject(new LspError("LSP_UNAVAILABLE", `LSP request "${method}" was cancelled.`));
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(
          new LspError(
            "LSP_SERVER_ERROR",
            `LSP request "${method}" timed out after ${timeoutMs} ms.`,
            { details: { method, timeoutMs } },
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      if (signal !== undefined) {
        if (signal.aborted) {
          cleanup();
          reject(new LspError("LSP_UNAVAILABLE", `LSP request "${method}" was cancelled.`));
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        cleanup,
      });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(error);
      }
    });
  }

  /** Send one notification. */
  notify(method: string, params?: unknown): void {
    if (!this.running) {
      throw new LspError("LSP_UNAVAILABLE", "The LSP server is not running.");
    }
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** Observe notifications; returns a removal function. */
  onNotification(listener: LspNotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  /**
   * Ask for `shutdown`, send `exit`, and terminate if the server does not
   * leave on its own. Safe to call more than once.
   */
  async stop(): Promise<void> {
    const child = this.child;
    if (child === undefined) return;
    if (!this.closed) {
      try {
        await this.request("shutdown", null, { timeoutMs: DEFAULT_SHUTDOWN_MS });
      } catch {
        // Servers are allowed to omit shutdown handling.
      }
      try {
        this.notify("exit", null);
      } catch {
        // Already gone.
      }
      await this.waitForClose(DEFAULT_SHUTDOWN_MS);
      if (!this.closed) {
        try {
          child.kill();
        } catch {
          // Already exited.
        }
        await this.waitForClose(DEFAULT_SHUTDOWN_MS);
      }
    }
    this.child = undefined;
  }

  private waitForClose(timeoutMs: number): Promise<void> {
    const child = this.child;
    if (child === undefined || this.closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private send(message: unknown): void {
    const child = this.child;
    if (child === undefined) {
      throw new LspError("LSP_UNAVAILABLE", "The LSP server is not running.");
    }
    child.stdin.write(encodeLspMessage(message));
  }

  private onData(chunk: Buffer): void {
    let messages: unknown[];
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      this.failAll(error);
      this.child?.kill();
      return;
    }
    for (const message of messages) {
      try {
        this.route(message);
      } catch (error) {
        this.failAll(error);
      }
    }
  }

  private route(message: unknown): void {
    if (!isRecord(message)) {
      throw new LspError("LSP_MALFORMED_RESPONSE", "LSP message is not a JSON object.");
    }
    const hasMethod = typeof message.method === "string";
    const hasId = message.id !== undefined && message.id !== null;
    if (hasMethod && hasId) {
      this.answerServerRequest(message.id, message.method as string, message.params);
      return;
    }
    if (hasMethod) {
      for (const listener of [...this.notificationListeners]) {
        listener(message.method as string, message.params);
      }
      return;
    }
    if (hasId) {
      this.resolveResponse(message);
      return;
    }
    throw new LspError("LSP_MALFORMED_RESPONSE", "LSP message has neither a method nor an id.");
  }

  private resolveResponse(message: Record<string, unknown>): void {
    const rawId = message.id;
    const id = typeof rawId === "number" ? rawId : Number(rawId);
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    pending.cleanup();
    if (message.error !== undefined) {
      const error = isRecord(message.error) ? message.error : {};
      const text = typeof error.message === "string" ? error.message : "LSP request failed.";
      const code = typeof error.code === "number" ? error.code : undefined;
      pending.reject(
        new LspError("LSP_SERVER_ERROR", text, {
          details: { ...(code === undefined ? {} : { code }), methodError: true },
        }),
      );
      return;
    }
    pending.resolve(message.result);
  }

  private answerServerRequest(id: unknown, method: string, params: unknown): void {
    let result: unknown = null;
    if (method === "workspace/configuration") {
      const items = isRecord(params) && Array.isArray(params.items) ? params.items : [];
      result = items.map(() => null);
    } else if (
      method !== "client/registerCapability" &&
      method !== "client/unregisterCapability" &&
      method !== "window/workDoneProgress/create" &&
      method !== "workspace/workspaceFolders" &&
      method !== "window/showMessageRequest"
    ) {
      this.send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unsupported client method "${method}".` },
      });
      return;
    }
    this.send({ jsonrpc: "2.0", id, result });
  }

  private failAll(error: unknown): void {
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
  }
}
