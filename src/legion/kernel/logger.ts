/**
 * Structured logging service.
 *
 * `ctx.logger` is the root logger; `ctx.logger("scope")` returns a named child
 * logger. The default sink writes one line per record to stderr; tests and
 * embedders can replace it.
 *
 * @module legion/kernel/logger
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogRecord {
  level: LogLevel;
  scope: string;
  args: unknown[];
  time: number;
}

export type LogSink = (record: LogRecord) => void;

export interface LoggerOptions {
  sink?: LogSink;
  level?: LogLevel;
  scope?: string;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  readonly scope: string;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  child(scope: string): Logger;
}

function defaultSink(record: LogRecord): void {
  const label = record.scope ? `[${record.scope}]` : "[legion]";
  const line = `${record.level.toUpperCase()} ${label} ${record.args
    .map((value) => {
      if (value instanceof Error) return value.stack ?? value.message;
      if (typeof value === "string") return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    })
    .join(" ")}`;
  process.stderr.write(`${line}\n`);
}

export class LoggerService {
  private readonly sink: LogSink;
  private readonly threshold: number;

  constructor(options: LoggerOptions = {}) {
    this.sink = options.sink ?? defaultSink;
    this.threshold = LEVEL_WEIGHT[options.level ?? "info"];
  }

  logger(scope = ""): Logger {
    const emit = (level: LogLevel, args: unknown[]): void => {
      if (LEVEL_WEIGHT[level] < this.threshold) return;
      this.sink({ level, scope, args, time: Date.now() });
    };
    return {
      scope,
      debug: (...args: unknown[]) => emit("debug", args),
      info: (...args: unknown[]) => emit("info", args),
      warn: (...args: unknown[]) => emit("warn", args),
      error: (...args: unknown[]) => emit("error", args),
      child: (childScope: string) => this.logger(scope ? `${scope}/${childScope}` : childScope),
    };
  }
}
