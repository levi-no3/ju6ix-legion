/**
 * Programmatic tool-calling runtime backed by `node:vm`.
 *
 * The VM bounds synchronous execution; asynchronous runs also race a deadline
 * and an abort signal. Programs are treated as hostile for output validation,
 * but this is not an OS or filesystem sandbox: bindings decide what authority
 * a program actually receives.
 *
 * @module legion/ptc/runtime
 */

import vm from "node:vm";
import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type {
  PtcBindingNamespace,
  PtcJsonValue,
  PtcOutput,
  PtcRunRequest,
  PtcRunResult,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_OUTPUT_LIMIT = 128 * 1024;
const DEFAULT_VALUE_LIMIT = 1024 * 1024;
const RESERVED_GLOBALS = new Set(["console", "inspect", "Image"]);
const RESERVED_WORDS = new Set([
  "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "enum", "export", "extends", "false",
  "finally", "for", "function", "if", "import", "in", "instanceof", "new",
  "null", "return", "super", "switch", "this", "throw", "true", "try",
  "typeof", "var", "void", "while", "with", "yield", "let", "static",
  "implements", "interface", "package", "private", "protected", "public",
  "arguments", "eval",
]);
const RESERVED_ERROR_MEMBERS = new Set(["name", "message", "stack"]);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export type PtcRuntimeErrorCode =
  | "PTC_INVALID_REQUEST"
  | "PTC_RUNTIME_UNAVAILABLE";

export class PtcRuntimeError extends HarnessError<PtcRuntimeErrorCode> {
  constructor(code: PtcRuntimeErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(code, message, options);
    this.name = "PtcRuntimeError";
  }
}

/** Validate that a value can cross a JSON boundary without loss. */
export function toJsonValue(value: unknown, seen = new Set<object>()): PtcJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite numbers are not JSON values.");
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error("Cyclic arrays are not JSON values.");
    seen.add(value);
    const result = value.map((entry) => toJsonValue(entry, seen));
    seen.delete(value);
    return result;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    // Plain objects may come from another VM realm, so compare the chain
    // rather than identity with this realm's Object.prototype.
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
      throw new Error("Only plain objects are JSON values.");
    }
    if (seen.has(value as object)) throw new Error("Cyclic objects are not JSON values.");
    seen.add(value as object);
    const result: Record<string, PtcJsonValue> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) throw new Error(`Property "${key}" is undefined.`);
      result[key] = toJsonValue(entry, seen);
    }
    seen.delete(value as object);
    return result;
  }
  throw new Error(`${typeof value} values are not JSON values.`);
}

function validateBindings(bindings: readonly PtcBindingNamespace[]): void {
  const names = new Set<string>();
  for (const binding of bindings) {
    if (!IDENTIFIER.test(binding.global) || RESERVED_WORDS.has(binding.global)) {
      throw new PtcRuntimeError("PTC_INVALID_REQUEST", `Invalid binding global "${binding.global}".`);
    }
    if (RESERVED_GLOBALS.has(binding.global)) {
      throw new PtcRuntimeError("PTC_INVALID_REQUEST", `Binding global "${binding.global}" is reserved.`);
    }
    if (names.has(binding.global)) {
      throw new PtcRuntimeError("PTC_INVALID_REQUEST", `Binding global "${binding.global}" is declared twice.`);
    }
    names.add(binding.global);
    if (binding.errorClass !== undefined) {
      const errorClass = binding.errorClass;
      if (!IDENTIFIER.test(errorClass.name) || RESERVED_WORDS.has(errorClass.name) || RESERVED_GLOBALS.has(errorClass.name)) {
        throw new PtcRuntimeError("PTC_INVALID_REQUEST", `Invalid binding error class "${errorClass.name}".`);
      }
      if (!IDENTIFIER.test(errorClass.memberNameProperty) || RESERVED_ERROR_MEMBERS.has(errorClass.memberNameProperty)) {
        throw new PtcRuntimeError(
          "PTC_INVALID_REQUEST",
          `Invalid binding error member "${errorClass.memberNameProperty}".`,
        );
      }
    }
  }
}

function bindingObject(binding: PtcBindingNamespace): Record<string, unknown> {
  const object = Object.create(null) as Record<string, unknown>;
  let BindingError: (new (message: string, member: string) => Error) | undefined;
  if (binding.errorClass !== undefined) {
    const property = binding.errorClass.memberNameProperty;
    BindingError = class extends Error {
      constructor(message: string, member: string) {
        super(message);
        this.name = binding.errorClass!.name;
        Object.defineProperty(this, property, {
          value: member,
          enumerable: true,
          configurable: true,
        });
      }
    };
  }
  for (const [name, fn] of Object.entries(binding.functions)) {
    object[name] = async (args: unknown): Promise<PtcJsonValue> => {
      try {
        const result = await fn(args);
        return toJsonValue(result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (BindingError !== undefined) throw new BindingError(message, name);
        throw new Error(`${binding.global}.${name}: ${message}`);
      }
    };
  }
  if (BindingError !== undefined) object[binding.errorClass!.name] = BindingError;
  return object;
}

export class PtcRuntime extends Service {
  static provide = "ptc";

  readonly language = "javascript";
  readonly isolation = "vm";
  readonly programFormat = "function-body" as const;
  readonly retainsState = false;

  constructor(ctx: Context) {
    super(ctx);
  }

  /** Run one program. Contract misuse rejects; program failures resolve. */
  async run(request: PtcRunRequest): Promise<PtcRunResult> {
    if (typeof request.program !== "string" || request.program.length === 0) {
      throw new PtcRuntimeError("PTC_INVALID_REQUEST", "program must be a non-empty string.");
    }
    if (this.ctx.$disposed) {
      throw new PtcRuntimeError("PTC_RUNTIME_UNAVAILABLE", "The PTC runtime is disposed.");
    }
    validateBindings(request.bindings);
    const started = Date.now();
    const output: PtcOutput[] = [];
    let outputBytes = 0;
    let outputTruncated = false;
    const emit = (text: string): void => {
      if (outputTruncated) return;
      const bytes = Buffer.byteLength(text, "utf8");
      if (outputBytes + bytes > DEFAULT_OUTPUT_LIMIT) {
        const remaining = Math.max(0, DEFAULT_OUTPUT_LIMIT - outputBytes);
        const clipped = Buffer.from(text, "utf8").subarray(0, remaining).toString("utf8");
        if (clipped.length > 0) output.push({ type: "text", text: clipped });
        outputTruncated = true;
        outputBytes = DEFAULT_OUTPUT_LIMIT;
        return;
      }
      outputBytes += bytes;
      output.push({ type: "text", text });
    };
    const sandbox: Record<string, unknown> = {
      console: {
        log: (...values: unknown[]) => emit(`${values.map(formatValue).join(" ")}\n`),
        info: (...values: unknown[]) => emit(`${values.map(formatValue).join(" ")}\n`),
        warn: (...values: unknown[]) => emit(`${values.map(formatValue).join(" ")}\n`),
        error: (...values: unknown[]) => emit(`${values.map(formatValue).join(" ")}\n`),
      },
      inspect: (value: unknown) => formatValue(value),
    };
    for (const binding of request.bindings) {
      sandbox[binding.global] = bindingObject(binding);
    }
    const context = vm.createContext(sandbox, {
      name: "legion-ptc",
      codeGeneration: { strings: true, wasm: false },
    });
    const timeout =
      request.timeoutMs === null
        ? null
        : Math.min(
            MAX_TIMEOUT_MS,
            Math.max(1, Math.floor(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)),
          );
    const wrapped = `(async () => {\n${request.program}\n})()`;
    let script: vm.Script;
    try {
      script = new vm.Script(wrapped, { filename: "ptc-program.js" });
    } catch (error) {
      return {
        output,
        ...(outputTruncated ? { outputTruncated } : {}),
        error: { kind: "exception", message: error instanceof Error ? error.message : String(error) },
        durationMs: Date.now() - started,
      };
    }
    let timeoutHandle: NodeJS.Timeout | undefined;
    let abortDeadline: ((error: Error) => void) | undefined;
    const onAbort = (): void => {
      abortDeadline?.(Object.assign(new Error("aborted"), { ptcKind: "abort" }));
    };
    const deadline = new Promise<never>((_resolve, reject) => {
      abortDeadline = reject;
      if (request.signal !== undefined) {
        if (request.signal.aborted) {
          reject(Object.assign(new Error("aborted"), { ptcKind: "abort" }));
          return;
        }
        request.signal.addEventListener("abort", onAbort, { once: true });
      }
      if (timeout !== null) {
        timeoutHandle = setTimeout(() => {
          reject(
            Object.assign(new Error(`Program exceeded its ${timeout} ms budget.`), {
              ptcKind: "timeout",
            }),
          );
        }, timeout);
        timeoutHandle.unref?.();
      }
    });
    try {
      const evaluation = Promise.resolve(
        script.runInContext(context, timeout === null ? {} : { timeout }),
      );
      let value: unknown;
      try {
        value = await Promise.race([evaluation, deadline]);
      } finally {
        void evaluation.catch(() => {});
      }
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (value === undefined) {
        return {
          output,
          ...(outputTruncated ? { outputTruncated } : {}),
          durationMs: Date.now() - started,
        };
      }
      if (request.discardCompletion) {
        return {
          output,
          ...(outputTruncated ? { outputTruncated } : {}),
          durationMs: Date.now() - started,
        };
      }
      let json: PtcJsonValue;
      try {
        json = toJsonValue(value);
      } catch (error) {
        return {
          output,
          ...(outputTruncated ? { outputTruncated } : {}),
          error: {
            kind: "invalid-output",
            message: `The completion value is not lossless JSON: ${error instanceof Error ? error.message : String(error)}`,
          },
          durationMs: Date.now() - started,
        };
      }
      const serialized = JSON.stringify(json);
      if (Buffer.byteLength(serialized, "utf8") > DEFAULT_VALUE_LIMIT) {
        return {
          output,
          ...(outputTruncated ? { outputTruncated } : {}),
          error: { kind: "output-limit", message: "The completion value exceeds the 1 MiB limit." },
          durationMs: Date.now() - started,
        };
      }
      return {
        value: json,
        output,
        ...(outputTruncated ? { outputTruncated } : {}),
        durationMs: Date.now() - started,
      };
    } catch (error) {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      const tagged = error as { ptcKind?: string; message?: string };
      if (tagged.ptcKind === "timeout" || tagged.ptcKind === "abort") {
        return {
          output,
          ...(outputTruncated ? { outputTruncated } : {}),
          error: {
            kind: tagged.ptcKind,
            message: tagged.message ?? tagged.ptcKind,
          },
          durationMs: Date.now() - started,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      const kind = /Script execution timed out/.test(message) ? "timeout" : "exception";
      return {
        output,
        ...(outputTruncated ? { outputTruncated } : {}),
        error: { kind, message },
        durationMs: Date.now() - started,
      };
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      request.signal?.removeEventListener("abort", onAbort);
    }
  }

  async release(_owner: object): Promise<void> {
    // Stateless runtime: nothing retained.
  }
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
