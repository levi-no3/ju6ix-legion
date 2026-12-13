/**
 * Language-server registry and high-level operations.
 *
 * The service owns one lazily started {@link LspClient} per configured server,
 * tracks open documents, caches pushed diagnostics, and normalizes protocol
 * results into Legion's small location/hover vocabulary.
 *
 * @module legion/lsp/service
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { LspClient } from "./client.js";
import { LspError } from "./errors.js";
import type {
  LspDiagnostic,
  LspDocument,
  LspHover,
  LspInstanceInfo,
  LspLocation,
  LspPosition,
  LspRange,
  LspServerConfig,
  LspServerStatus,
  LspServiceOptions,
  LspSeverity,
} from "./types.js";
import { languageIdForPath, normalizePosition, normalizeRange, pathToUri, uriToPath } from "./uri.js";

const SERVER_ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const DEFAULT_DIAGNOSTICS_WAIT_MS = 1_000;

interface Instance {
  id: string;
  config: LspServerConfig;
  status: LspServerStatus;
  capabilities: Record<string, unknown>;
  client: LspClient | undefined;
  diagnostics: Map<string, LspDiagnostic[]>;
  waiters: Map<string, Set<() => void>>;
  documents: Map<string, LspDocument>;
  error: string | undefined;
  starting: Promise<LspInstanceInfo> | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cloneDocument(document: LspDocument): LspDocument {
  return { ...document };
}

function locationFrom(value: unknown): LspLocation | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.uri === "string") {
    const range = normalizeRange(value.range);
    return range === undefined ? undefined : { uri: value.uri, range };
  }
  if (typeof value.targetUri === "string") {
    const range = normalizeRange(value.targetSelectionRange) ?? normalizeRange(value.targetRange);
    return range === undefined ? undefined : { uri: value.targetUri, range };
  }
  return undefined;
}

/** Normalize `Location | Location[] | LocationLink[] | null`. */
export function normalizeLocations(result: unknown): LspLocation[] {
  if (result === null || result === undefined) return [];
  if (Array.isArray(result)) {
    return result.map(locationFrom).filter((value): value is LspLocation => value !== undefined);
  }
  const single = locationFrom(result);
  return single === undefined ? [] : [single];
}

function markupText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  if (typeof value.value === "string") {
    const language = typeof value.language === "string" ? value.language : undefined;
    return language === undefined || language === ""
      ? value.value
      : `\`\`\`${language}\n${value.value}\n\`\`\``;
  }
  return undefined;
}

/** Normalize `Hover | null` into plain text plus an optional range. */
export function normalizeHover(result: unknown): LspHover | null {
  if (!isRecord(result)) return null;
  const raw = result.contents;
  let contents: string;
  if (Array.isArray(raw)) {
    contents = raw
      .map(markupText)
      .filter((value): value is string => value !== undefined)
      .join("\n\n");
  } else {
    contents = markupText(raw) ?? "";
  }
  if (contents.trim() === "") return null;
  const range = normalizeRange(result.range);
  return range === undefined ? { contents } : { contents, range };
}

function severityOf(value: unknown): LspSeverity {
  return value === 2 || value === 3 || value === 4 ? value : 1;
}

function diagnosticFrom(uri: string, value: unknown): LspDiagnostic | undefined {
  if (!isRecord(value)) return undefined;
  const range = normalizeRange(value.range);
  if (range === undefined) return undefined;
  if (typeof value.message !== "string") return undefined;
  const diagnostic: LspDiagnostic = {
    uri,
    range,
    severity: severityOf(value.severity),
    message: value.message,
  };
  if (typeof value.source === "string") diagnostic.source = value.source;
  if (typeof value.code === "string" || typeof value.code === "number") diagnostic.code = value.code;
  return diagnostic;
}

function cloneLocation(location: LspLocation): LspLocation {
  return {
    uri: location.uri,
    range: {
      start: { ...location.range.start },
      end: { ...location.range.end },
    },
  };
}

function validateServerConfig(config: LspServerConfig): void {
  if (!Array.isArray(config.command) || config.command.length === 0) {
    throw new LspError("LSP_INVALID_PROVIDER", "An LSP server needs a non-empty command array.");
  }
  if (config.command.some((part) => typeof part !== "string" || part.trim() === "")) {
    throw new LspError("LSP_INVALID_PROVIDER", "Every LSP command part must be a non-empty string.");
  }
  if (config.rootUri !== undefined && config.rootUri !== null && typeof config.rootUri !== "string") {
    throw new LspError("LSP_INVALID_PROVIDER", "rootUri must be a string or null.");
  }
}

function validateServerId(id: string): void {
  if (!SERVER_ID_PATTERN.test(id)) {
    throw new LspError(
      "LSP_INVALID_PROVIDER",
      `Invalid LSP server id "${id}"; use lowercase letters, digits, and hyphens.`,
    );
  }
}

/**
 * The `lsp` service.
 */
export class LspService extends Service {
  static provide = "lsp";

  private readonly instances = new Map<string, Instance>();
  private readonly requestTimeoutMs: number;
  private readonly maxMessageBytes: number | undefined;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly diagnosticsWaitMs: number;

  constructor(ctx: Context, options: LspServiceOptions = {}) {
    super(ctx);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.maxMessageBytes = options.maxMessageBytes;
    this.env = options.env;
    this.diagnosticsWaitMs = Math.max(0, options.diagnosticsWaitMs ?? DEFAULT_DIAGNOSTICS_WAIT_MS);
    for (const [id, config] of Object.entries(options.servers ?? {})) {
      this.registerServer(id, config);
    }
  }

  /** Register one server; the id must be unique and URL-safe. */
  registerServer(id: string, config: LspServerConfig): () => void {
    validateServerId(id);
    validateServerConfig(config);
    if (this.instances.has(id)) {
      throw new LspError("LSP_CONFLICT", `LSP server "${id}" is already registered.`);
    }
    const instance: Instance = {
      id,
      config: structuredClone({ ...config, command: [...config.command] }),
      status: "stopped",
      capabilities: {},
      client: undefined,
      diagnostics: new Map(),
      waiters: new Map(),
      documents: new Map(),
      error: undefined,
      starting: undefined,
    };
    this.instances.set(id, instance);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      if (this.instances.get(id) === instance) this.instances.delete(id);
      void instance.client?.stop();
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Remove one server after stopping it. */
  async unregisterServer(id: string): Promise<boolean> {
    const instance = this.instances.get(id);
    if (instance === undefined) return false;
    this.instances.delete(id);
    await instance.client?.stop();
    return true;
  }

  /** Every server and its current status. */
  listServers(): LspInstanceInfo[] {
    return [...this.instances.values()].map((instance) => this.info(instance));
  }

  /** One server snapshot. */
  status(id: string): LspInstanceInfo {
    return this.info(this.require(id));
  }

  /** Start a server if it is not already running. */
  async startServer(id: string): Promise<LspInstanceInfo> {
    const instance = this.require(id);
    if (instance.status === "running" && instance.client?.running === true) {
      return this.info(instance);
    }
    if (instance.starting !== undefined) return instance.starting;
    instance.status = "starting";
    instance.error = undefined;
    const starting = this.startInstance(instance).finally(() => {
      instance.starting = undefined;
    });
    instance.starting = starting;
    return starting;
  }

  /** Stop a server and clear its synchronized documents. */
  async stopServer(id: string): Promise<LspInstanceInfo> {
    const instance = this.require(id);
    if (instance.starting !== undefined) {
      try {
        await instance.starting;
      } catch {
        // The failed start already recorded its error.
      }
    }
    const client = instance.client;
    instance.client = undefined;
    instance.capabilities = {};
    instance.documents.clear();
    instance.status = "stopped";
    instance.starting = undefined;
    if (client !== undefined) await client.stop();
    this.ctx.emit("lsp/stopped", { serverId: id });
    return this.info(instance);
  }

  /** True when the service is synchronizing this document. */
  isDocumentOpen(id: string, uri: string): boolean {
    return this.require(id).documents.has(uri);
  }

  /** Open or update a document on one server. */
  async openDocument(
    id: string,
    input: { uri?: string; path?: string; text?: string; languageId?: string },
  ): Promise<LspDocument> {
    const instance = await this.ensureRunning(id);
    const base = instance.config.cwd ?? process.cwd();
    const uri = input.uri
      ?? (input.path === undefined ? undefined : pathToUri(path.resolve(base, input.path)));
    if (uri === undefined) {
      throw new LspError("LSP_INVALID_PROVIDER", "open needs a document uri or path.");
    }
    let text = input.text;
    if (text === undefined) {
      try {
        text = await fs.readFile(uriToPath(uri), "utf8");
      } catch (error) {
        throw new LspError("LSP_UNAVAILABLE", `Could not read the document at "${uri}".`, { cause: error });
      }
    }
    const languageId = input.languageId
      ?? instance.config.languageId
      ?? languageIdForPath(uri.startsWith("file:") ? uriToPath(uri) : uri);
    const existing = instance.documents.get(uri);
    const version = existing === undefined ? 1 : existing.version + 1;
    const document: LspDocument = { uri, languageId, version, text };
    const client = this.mustClient(instance);
    if (existing === undefined) {
      client.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version, text },
      });
    } else {
      client.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    }
    instance.documents.set(uri, document);
    return cloneDocument(document);
  }

  /** Close a synchronized document. */
  closeDocument(id: string, uri: string): boolean {
    const instance = this.require(id);
    const document = instance.documents.get(uri);
    if (document === undefined) return false;
    this.mustClient(instance).notify("textDocument/didClose", { textDocument: { uri } });
    instance.documents.delete(uri);
    return true;
  }

  /** Resolve definitions at a zero-based position. */
  async definition(id: string, uri: string, position: LspPosition): Promise<LspLocation[]> {
    const instance = await this.ensureRunning(id);
    this.requireCapability(instance, "definitionProvider", "definitions");
    const result = await this.mustClient(instance).request(
      "textDocument/definition",
      { textDocument: { uri }, position },
    );
    return normalizeLocations(result).map(cloneLocation);
  }

  /** Resolve hover text at a zero-based position. */
  async hover(id: string, uri: string, position: LspPosition): Promise<LspHover | null> {
    const instance = await this.ensureRunning(id);
    this.requireCapability(instance, "hoverProvider", "hover information");
    const result = await this.mustClient(instance).request(
      "textDocument/hover",
      { textDocument: { uri }, position },
    );
    return normalizeHover(result);
  }

  /** Cached diagnostics for one document or the whole server. */
  diagnostics(id: string, uri?: string): LspDiagnostic[] {
    const instance = this.require(id);
    if (uri !== undefined) {
      return (instance.diagnostics.get(uri) ?? []).map((diagnostic) => ({
        ...diagnostic,
        range: { start: { ...diagnostic.range.start }, end: { ...diagnostic.range.end } },
      }));
    }
    const all: LspDiagnostic[] = [];
    for (const values of instance.diagnostics.values()) all.push(...values);
    return all;
  }

  /**
   * Wait until the next pushed diagnostics batch for `uri`, or return the
   * cached batch after `timeoutMs`. Used by the tool after opening a file.
   */
  waitForDiagnostics(
    id: string,
    uri: string,
    timeoutMs = this.diagnosticsWaitMs,
  ): Promise<LspDiagnostic[]> {
    const instance = this.require(id);
    const cached = instance.diagnostics.get(uri);
    if (cached !== undefined && cached.length > 0) {
      return Promise.resolve(this.diagnostics(id, uri));
    }
    if (timeoutMs <= 0) return Promise.resolve(this.diagnostics(id, uri));
    return new Promise((resolve) => {
      const waiters = instance.waiters.get(uri) ?? new Set();
      instance.waiters.set(uri, waiters);
      const finish = (): void => {
        clearTimeout(timer);
        waiters.delete(waiter);
        if (waiters.size === 0) instance.waiters.delete(uri);
      };
      const waiter = (): void => {
        finish();
        resolve(this.diagnostics(id, uri));
      };
      waiters.add(waiter);
      const timer = setTimeout(() => {
        finish();
        resolve(this.diagnostics(id, uri));
      }, timeoutMs);
      timer.unref?.();
    });
  }

  private async startInstance(instance: Instance): Promise<LspInstanceInfo> {
    const config = instance.config;
    const client = new LspClient({
      command: config.command,
      ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
      ...(this.env === undefined && config.env === undefined
        ? {}
        : { env: { ...this.env, ...config.env } }),
      requestTimeoutMs: config.requestTimeoutMs ?? this.requestTimeoutMs,
      ...(this.maxMessageBytes === undefined ? {} : { maxMessageBytes: this.maxMessageBytes }),
    });
    instance.client = client;
    client.onNotification((method, params) => {
      if (method === "textDocument/publishDiagnostics") {
        this.acceptDiagnostics(instance, params);
      }
      this.ctx.emit("lsp/notification", { serverId: instance.id, method, params });
    });
    client.start();
    try {
      const result = await client.request(
        "initialize",
        {
          processId: process.pid,
          clientInfo: { name: "ju6ix-legion", version: "1.0.0" },
          rootUri: config.rootUri ?? (config.cwd === undefined ? null : pathToUri(config.cwd)),
          capabilities: {
            textDocument: {
              synchronization: { dynamicRegistration: false, didSave: true },
              definition: { linkSupport: true },
              hover: { contentFormat: ["markdown", "plaintext"] },
              publishDiagnostics: { relatedInformation: true },
            },
            workspace: { workspaceFolders: false, configuration: false },
          },
          ...(config.initializationOptions === undefined
            ? {}
            : { initializationOptions: config.initializationOptions }),
        },
        { timeoutMs: config.requestTimeoutMs ?? this.requestTimeoutMs },
      );
      const capabilities = isRecord(result) && isRecord(result.capabilities)
        ? result.capabilities
        : {};
      instance.capabilities = structuredClone(capabilities);
      instance.status = "running";
      instance.error = undefined;
      client.notify("initialized", {});
      this.ctx.emit("lsp/started", { serverId: instance.id });
      return this.info(instance);
    } catch (error) {
      instance.status = "failed";
      instance.error = error instanceof Error ? error.message : String(error);
      instance.client = undefined;
      await client.stop();
      throw error;
    }
  }

  private async ensureRunning(id: string): Promise<Instance> {
    const instance = this.require(id);
    await this.startServer(id);
    if (instance.status !== "running") {
      throw new LspError(
        "LSP_UNAVAILABLE",
        `LSP server "${id}" is ${instance.status}${instance.error === undefined ? "" : `: ${instance.error}`}.`,
      );
    }
    return instance;
  }

  private require(id: string): Instance {
    const instance = this.instances.get(id);
    if (instance === undefined) {
      throw new LspError("LSP_INVALID_PROVIDER", `Unknown LSP server "${id}".`);
    }
    return instance;
  }

  private mustClient(instance: Instance): LspClient {
    if (instance.client === undefined || !instance.client.running) {
      throw new LspError("LSP_UNAVAILABLE", `LSP server "${instance.id}" is not running.`);
    }
    return instance.client;
  }

  private requireCapability(instance: Instance, key: string, label: string): void {
    const value = instance.capabilities[key];
    if (!value) {
      throw new LspError(
        "LSP_UNSUPPORTED_OPERATION",
        `LSP server "${instance.id}" does not provide ${label}.`,
      );
    }
  }

  private acceptDiagnostics(instance: Instance, params: unknown): void {
    if (!isRecord(params) || typeof params.uri !== "string" || !Array.isArray(params.diagnostics)) {
      return;
    }
    const uri = params.uri;
    const diagnostics = params.diagnostics
      .map((value) => diagnosticFrom(uri, value))
      .filter((value): value is LspDiagnostic => value !== undefined);
    instance.diagnostics.set(uri, diagnostics);
    const waiters = instance.waiters.get(uri);
    if (waiters !== undefined) {
      instance.waiters.delete(uri);
      for (const waiter of [...waiters]) waiter();
    }
    this.ctx.emit("lsp/diagnostics", { serverId: instance.id, uri, diagnostics });
  }

  private info(instance: Instance): LspInstanceInfo {
    return {
      id: instance.id,
      status: instance.status,
      capabilities: structuredClone(instance.capabilities),
      openDocuments: instance.documents.size,
      diagnosticFiles: instance.diagnostics.size,
      ...(instance.error === undefined ? {} : { error: instance.error }),
    };
  }
}

/** Build a URI from a tool-provided path resolved against `cwd`. */
export function documentUri(cwd: string, requested: string): string {
  return pathToUri(path.resolve(cwd, requested));
}
