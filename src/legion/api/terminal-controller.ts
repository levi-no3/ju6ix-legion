/**
 * Terminal controller: lightweight managed child processes.
 *
 * This is not a PTY: it exposes argv-only spawn, stdin writes, listing, and
 * termination over the existing subprocess service. The model-facing shell
 * tool remains the primary terminal surface; this controller is for sidebar
 * terminals and diagnostics.
 *
 * @module legion/api/terminal-controller
 */

import type { SubprocessHandle, SubprocessService } from "../subprocess/index.js";
import { randomUuid } from "../kernel/crypto.js";
import { ApiError } from "./errors.js";
import {
  bodyObject,
  optionalBoolean,
  optionalString,
  optionalStringArray,
} from "./helpers.js";
import type { ApiContribution, ApiRoute } from "./types.js";

export interface TerminalControllerOptions {
  subprocess: SubprocessService;
  /** Retained terminals; defaults to 8. */
  maxTerminals?: number;
}

interface TerminalRecord {
  id: string;
  sessionId?: string;
  argv: readonly string[];
  cwd?: string;
  handle: SubprocessHandle;
  startedAt: number;
  running: boolean;
  exitCode?: number | null;
  signal?: string | null;
  error?: string;
}

/**
 * The `ctx.terminalController` HTTP controller.
 */
export class TerminalController {
  private readonly subprocess: SubprocessService;
  private readonly maxTerminals: number;
  private readonly terminals = new Map<string, TerminalRecord>();

  constructor(options: TerminalControllerOptions) {
    this.subprocess = options.subprocess;
    const maxTerminals = options.maxTerminals ?? 8;
    if (!Number.isSafeInteger(maxTerminals) || maxTerminals < 1) {
      throw new TypeError("maxTerminals must be a positive safe integer.");
    }
    this.maxTerminals = maxTerminals;
  }

  contribution(): ApiContribution {
    return { routes: this.routes() };
  }

  routes(): ApiRoute[] {
    return [
      {
        method: "GET",
        path: "/api/terminals",
        access: { action: "terminal/list" },
        handler: (context) => ({ terminals: this.list(context.searchParams.get("sessionId") ?? undefined) }),
      },
      {
        method: "GET",
        path: "/api/terminals/environment",
        access: { action: "terminal/list" },
        handler: () => this.environment(),
      },
      {
        method: "POST",
        path: "/api/terminals",
        access: { action: "terminal/create" },
        handler: (context) => this.create(context.body),
      },
      {
        method: "GET",
        path: "/api/terminals/:terminalId",
        access: { action: "terminal/list" },
        handler: (context) => this.detail(context.params.terminalId),
      },
      {
        method: "POST",
        path: "/api/terminals/:terminalId/input",
        access: { action: "terminal/control" },
        handler: (context) => this.input(context.params.terminalId, context.body),
      },
      {
        method: "DELETE",
        path: "/api/terminals/:terminalId",
        access: { action: "terminal/control" },
        handler: (context) => this.close(context.params.terminalId),
      },
    ];
  }

  private environment(): unknown {
    return {
      platform: process.platform,
      cwd: process.cwd(),
      shell: process.platform === "win32"
        ? process.env.ComSpec ?? "cmd.exe"
        : process.env.SHELL ?? "/bin/sh",
    };
  }

  private list(sessionId: string | undefined): unknown[] {
    return [...this.terminals.values()]
      .filter((record) => sessionId === undefined || record.sessionId === sessionId)
      .map((record) => this.summary(record));
  }

  private detail(id: string): unknown {
    return this.summary(this.require(id));
  }

  private create(raw: unknown): unknown {
    const body = bodyObject(raw);
    const argv = optionalStringArray(body, "argv");
    if (argv === undefined) throw new ApiError("TERMINAL_ARGV_REQUIRED", '"argv" is required.', 400);
    if (this.terminals.size >= this.maxTerminals) {
      throw new ApiError(
        "TERMINAL_LIMIT",
        `At most ${this.maxTerminals} terminals may be retained.`,
        409,
      );
    }
    const cwd = optionalString(body, "cwd");
    const sessionId = optionalString(body, "sessionId");
    const timeoutMs = optionalPositiveInteger(body, "timeoutMs");
    const handle = this.subprocess.spawn({
      argv,
      ...(cwd === undefined ? {} : { cwd }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const record: TerminalRecord = {
      id: randomUuid(),
      ...(sessionId === undefined ? {} : { sessionId }),
      argv,
      ...(cwd === undefined ? {} : { cwd }),
      handle,
      startedAt: Date.now(),
      running: true,
    };
    this.terminals.set(record.id, record);
    void handle.done.then(
      (result) => {
        record.running = false;
        record.exitCode = result.exitCode;
        record.signal = result.signal;
      },
      (error: unknown) => {
        record.running = false;
        record.error = error instanceof Error ? error.message : String(error);
      },
    );
    return this.summary(record);
  }

  private input(id: string, raw: unknown): unknown {
    const record = this.require(id);
    if (!record.running) {
      throw new ApiError("TERMINAL_EXITED", `Terminal "${id}" has exited.`, 409);
    }
    const body = bodyObject(raw);
    const text = optionalString(body, "text");
    const end = optionalBoolean(body, "end") ?? false;
    if (text === undefined && !end) {
      throw new ApiError("TERMINAL_INPUT_REQUIRED", 'Provide "text" and/or "end".', 400);
    }
    if (text !== undefined) record.handle.write(text);
    if (end) record.handle.endInput();
    return { written: text === undefined ? 0 : text.length, ended: end };
  }

  private close(id: string): unknown {
    const record = this.require(id);
    record.handle.terminate();
    return { closed: true, id };
  }

  private require(id: string): TerminalRecord {
    const record = this.terminals.get(id);
    if (record === undefined) {
      throw new ApiError("TERMINAL_NOT_FOUND", `Terminal "${id}" was not found.`, 404);
    }
    return record;
  }

  private summary(record: TerminalRecord): unknown {
    return {
      id: record.id,
      ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
      argv: record.argv,
      ...(record.cwd === undefined ? {} : { cwd: record.cwd }),
      pid: record.handle.pid,
      startedAt: record.startedAt,
      running: record.running,
      ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }),
      ...(record.signal === undefined ? {} : { signal: record.signal }),
      ...(record.error === undefined ? {} : { error: record.error }),
    };
  }
}

function optionalPositiveInteger(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new ApiError("TERMINAL_INVALID_TIMEOUT", `"${key}" must be a positive safe integer.`, 400);
  }
  return value;
}
