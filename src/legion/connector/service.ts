/**
 * Declarative connector registry.
 *
 * Connectors describe REST services once; calls resolve path/query values,
 * inject credentials from an environment variable or an explicit override,
 * enforce a deadline and response cap, and redact query-string credentials
 * from the returned URL.
 *
 * @module legion/connector/service
 */

import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type {
  ConnectorCallOptions,
  ConnectorCallResult,
  ConnectorDefinition,
  ConnectorServiceOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const ID_PATTERN = /^[a-z][a-z0-9-]*$/;

export type ConnectorErrorCode =
  | "CONNECTOR_INVALID"
  | "CONNECTOR_NOT_FOUND"
  | "CONNECTOR_OPERATION_NOT_FOUND"
  | "CONNECTOR_MISSING_PATH"
  | "CONNECTOR_AUTH_MISSING"
  | "CONNECTOR_TIMEOUT"
  | "CONNECTOR_ABORTED"
  | "CONNECTOR_FETCH_FAILED";

export class ConnectorError extends HarnessError<ConnectorErrorCode> {
  constructor(code: ConnectorErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(code, message, options);
    this.name = "ConnectorError";
  }
}

function validate(definition: ConnectorDefinition): void {
  if (!ID_PATTERN.test(definition.id)) {
    throw new ConnectorError("CONNECTOR_INVALID", `Invalid connector id "${definition.id}".`);
  }
  if (!definition.baseUrl.startsWith("https://") && !definition.baseUrl.startsWith("http://")) {
    throw new ConnectorError("CONNECTOR_INVALID", `Connector "${definition.id}" needs an HTTP base URL.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(definition.baseUrl);
  } catch {
    throw new ConnectorError("CONNECTOR_INVALID", `Connector "${definition.id}" has an invalid base URL.`);
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new ConnectorError("CONNECTOR_INVALID", `Connector "${definition.id}" must use HTTPS.`);
  }
  if (Object.keys(definition.operations).length === 0) {
    throw new ConnectorError("CONNECTOR_INVALID", `Connector "${definition.id}" has no operations.`);
  }
  for (const [name, operation] of Object.entries(definition.operations)) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) {
      throw new ConnectorError("CONNECTOR_INVALID", `Connector "${definition.id}" has invalid operation "${name}".`);
    }
    if (!operation.path.startsWith("/")) {
      throw new ConnectorError("CONNECTOR_INVALID", `Operation "${definition.id}.${name}" path must start with "/".`);
    }
    if (/\s/.test(operation.path)) {
      throw new ConnectorError("CONNECTOR_INVALID", `Operation "${definition.id}.${name}" path must not contain spaces.`);
    }
    for (const key of operation.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key[1])) {
        throw new ConnectorError("CONNECTOR_INVALID", `Operation "${definition.id}.${name}" has an invalid placeholder.`);
      }
    }
  }
  if ((definition.auth.kind === "header" || definition.auth.kind === "query") && !definition.auth.name) {
    throw new ConnectorError("CONNECTOR_INVALID", `Connector "${definition.id}" auth needs a name.`);
  }
}

function encodePathValue(value: string | number): string {
  return encodeURIComponent(String(value));
}

export class ConnectorService extends Service {
  static provide = "connectors";

  private readonly connectors = new Map<string, ConnectorDefinition>();
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly env: NodeJS.ProcessEnv;

  constructor(ctx: Context, options: ConnectorServiceOptions = {}) {
    super(ctx);
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = positive(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs");
    this.maxBytes = positive(options.maxBytes, DEFAULT_MAX_BYTES, "maxBytes");
    this.env = options.env ?? process.env;
  }

  /** Register one connector; registration is disposed with the context. */
  register(definition: ConnectorDefinition): () => void {
    validate(definition);
    if (this.connectors.has(definition.id)) {
      throw new ConnectorError(
        "CONNECTOR_INVALID",
        `Connector "${definition.id}" is already registered.`,
      );
    }
    this.connectors.set(definition.id, definition);
    const dispose = (): void => {
      if (this.connectors.get(definition.id) === definition) {
        this.connectors.delete(definition.id);
      }
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Registered connector ids. */
  list(): { id: string; name: string; description: string; operations: string[] }[] {
    return [...this.connectors.values()]
      .map((definition) => ({
        id: definition.id,
        name: definition.name,
        description: definition.description,
        operations: Object.keys(definition.operations),
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** One connector definition. */
  get(id: string): ConnectorDefinition | undefined {
    return this.connectors.get(id);
  }

  /** Resolve one operation and call its REST endpoint. */
  async call(
    id: string,
    operationName: string,
    options: ConnectorCallOptions = {},
  ): Promise<ConnectorCallResult> {
    const definition = this.connectors.get(id);
    if (definition === undefined) {
      throw new ConnectorError("CONNECTOR_NOT_FOUND", `Unknown connector "${id}".`);
    }
    const operation = definition.operations[operationName];
    if (operation === undefined) {
      throw new ConnectorError(
        "CONNECTOR_OPERATION_NOT_FOUND",
        `Connector "${id}" has no operation "${operationName}".`,
      );
    }
    let path = operation.path;
    for (const match of operation.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)) {
      const key = match[1];
      const value = options.path?.[key];
      if (value === undefined) {
        throw new ConnectorError(
          "CONNECTOR_MISSING_PATH",
          `Operation "${id}.${operationName}" requires path value "${key}".`,
        );
      }
      path = path.replace(match[0], encodePathValue(value));
    }
    const base = new URL(definition.baseUrl.endsWith("/") ? definition.baseUrl : `${definition.baseUrl}/`);
    const url = new URL(path.replace(/^\/+/, ""), base);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const credentials = options.credentials ?? {};
    const token =
      credentials.token ??
      (definition.auth.env === undefined ? undefined : this.env[definition.auth.env]);
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(definition.headers ?? {}),
      ...(credentials.headers ?? {}),
    };
    if (definition.auth.kind !== "none" && token === undefined) {
      throw new ConnectorError(
        "CONNECTOR_AUTH_MISSING",
        `Connector "${id}" requires ${definition.auth.env ?? "a token"}.`,
      );
    }
    if (token !== undefined) {
      if (definition.auth.kind === "bearer") headers.authorization = `Bearer ${token}`;
      else if (definition.auth.kind === "header") headers[definition.auth.name!] = token;
      else if (definition.auth.kind === "query") {
        url.searchParams.set(definition.auth.name!, token);
      }
    }
    for (const [key, value] of Object.entries(credentials.query ?? {})) {
      url.searchParams.set(key, value);
    }
    let body: string | undefined;
    if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      if (body === undefined) {
        throw new ConnectorError("CONNECTOR_INVALID", "The request body is not JSON-serializable.");
      }
      if (headers["content-type"] === undefined) headers["content-type"] = "application/json";
    }
    const redacted = new URL(url);
    if (definition.auth.kind === "query") redacted.searchParams.delete(definition.auth.name!);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), positive(options.timeoutMs, this.timeoutMs, "timeoutMs"));
    timeout.unref?.();
    const onAbort = (): void => controller.abort();
    if (options.signal !== undefined) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: operation.method,
          headers,
          ...(body === undefined ? {} : { body }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw new ConnectorError(
            options.signal?.aborted ? "CONNECTOR_ABORTED" : "CONNECTOR_TIMEOUT",
            options.signal?.aborted
              ? `Connector "${id}.${operationName}" was aborted.`
              : `Connector "${id}.${operationName}" exceeded its deadline.`,
            { cause: error },
          );
        }
        throw new ConnectorError(
          "CONNECTOR_FETCH_FAILED",
          `Connector "${id}.${operationName}" could not be reached.`,
          { cause: error },
        );
      }
      const headerRecord: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headerRecord[key] = value;
      });
      const read = await readBounded(response, positive(options.maxBytes, this.maxBytes, "maxBytes"));
      const text = read.text;
      let parsed: unknown = text;
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("json") || text.trimStart().startsWith("{") || text.trimStart().startsWith("[")) {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          parsed = text;
        }
      }
      return {
        status: response.status,
        ok: response.ok,
        headers: headerRecord,
        body: parsed,
        text,
        truncated: read.truncated,
        url: redacted.toString(),
      };
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }
}

async function readBounded(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (response.body === null) {
    return { text: await response.text(), truncated: false };
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    const chunk = Buffer.from(value);
    if (total + chunk.length > maxBytes) {
      chunks.push(chunk.subarray(0, maxBytes - total));
      total = maxBytes;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(chunk);
    total += chunk.length;
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
}

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new ConnectorError("CONNECTOR_INVALID", `${name} must be positive.`);
  }
  return Math.floor(value);
}
