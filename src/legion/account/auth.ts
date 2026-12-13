/**
 * DeepSeek request authentication.
 *
 * A consumer names the credential kinds its API accepts and the billing its
 * settings choose; this service orders the kinds, binds each to the deployment
 * its credential belongs to, and releases the request headers of the first kind
 * that has a credential.
 *
 * @module legion/account/auth
 */

import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import {
  credentialRef,
  type CredentialRef,
  type CredentialStore,
} from "../auth/index.js";
import type { AccountService } from "./service.js";

/** The two credentials a DeepSeek API accepts. */
export type DeepSeekAuthKind = "api-key" | "account";

/** Which credential pays: one kind only, or `auto`, which follows the route. */
export type DeepSeekAuthBilling = "auto" | DeepSeekAuthKind;

/** Request header an API key is sent in. */
export type DeepSeekApiKeyHeader = "authorization" | "x-api-key";

/** Deployment and credential reference of one kind. */
export interface DeepSeekAuthConnection {
  /** Base URL of the deployment; its origin bounds every destination. */
  readonly baseURL: string;
  /** API key only: reference the key is read under; `DEEPSEEK_API_KEY` by default. */
  readonly reference?: CredentialRef;
  /** API key only: owner prefixed to an unusable-key diagnostic. */
  readonly owner?: string;
}

/** Where one request goes. */
export type DeepSeekAuthDestination =
  | { readonly path: string }
  | { readonly url: string };

/** One request that needs a DeepSeek credential. */
export interface DeepSeekAuthRequest {
  /** Name of the requesting plugin, used in diagnostics. */
  readonly consumer: string;
  /** Kinds the destination accepts. */
  readonly accepts: readonly DeepSeekAuthKind[];
  /** Which credential pays; `auto` when omitted. */
  readonly billing?: DeepSeekAuthBilling;
  /** Provider route of the conversation this request serves. */
  readonly route?: string | undefined;
  /** Where the request goes. */
  readonly destination: DeepSeekAuthDestination;
  /** Per-call connection overrides. */
  readonly connections?: Readonly<Partial<Record<DeepSeekAuthKind, DeepSeekAuthConnection>>>;
  /** Headers an API key is sent in; `authorization` when omitted. */
  readonly apiKeyHeaders?: readonly DeepSeekApiKeyHeader[];
}

/** One released credential, ready to send. */
export interface DeepSeekAuthorization {
  readonly kind: DeepSeekAuthKind;
  /** Absolute URL the request is sent to. */
  readonly endpoint: string;
  readonly headers: Readonly<Record<string, string>>;
  /** API key only: the reference the key was read under. */
  readonly reference?: CredentialRef;
}

/** One candidate kind, in billing order; nothing is read until asked. */
export interface DeepSeekAuthCandidate {
  readonly kind: DeepSeekAuthKind;
  readonly endpoint: string;
  readonly reference?: CredentialRef;
  configured(): Promise<boolean>;
  resolve(signal?: AbortSignal): Promise<DeepSeekAuthorization | undefined>;
}

/** A kind whose connection does not resolve. */
export interface DeepSeekAuthUnresolved {
  readonly kind: DeepSeekAuthKind;
  readonly unresolved: "connection" | "deployment";
  readonly error: unknown;
}

export type DeepSeekAuthErrorCode =
  | "DUPLICATE_CONNECTION"
  | "INVALID_CREDENTIAL"
  | "UNRESOLVED_CONNECTION";

export class DeepSeekAuthError extends HarnessError<DeepSeekAuthErrorCode> {
  constructor(
    code: DeepSeekAuthErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = "DeepSeekAuthError";
  }
}

export interface DeepSeekAuthOptions {
  /** Credential store holding the API key reference. */
  credentials: CredentialStore;
  /** Optional account service providing the account sign-in. */
  account?: Pick<AccountService, "authorizationHeaders">;
  /** Environment used for unconnected deployments; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Official API origin; defaults to `https://api.deepseek.com`. */
  officialBaseUrl?: string;
  /** Variable naming the account deployment; defaults to `DEEPSEEK_BASE_URL`. */
  baseUrlEnv?: string;
}

const OFFICIAL_BASE_URL = "https://api.deepseek.com";
const DEEPSEEK_BASE_URL_ENV = "DEEPSEEK_BASE_URL";
const API_KEY_REFERENCE = credentialRef("DEEPSEEK_API_KEY");
const LEGAL_API_KEY = /^[\x21-\x7E]+$/;

type ApiKeyRejection = "empty" | "illegalCharacters";

function normalizeApiKey(raw: string): { ok: true; value: string } | { ok: false; reason: ApiKeyRejection } {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, reason: "empty" };
  if (!LEGAL_API_KEY.test(value)) return { ok: false, reason: "illegalCharacters" };
  return { ok: true, value };
}

function unusableKey(reason: ApiKeyRejection, owner: string, reference: string): string {
  const defect: Record<ApiKeyRejection, string> = {
    empty: `is blank; set ${reference} to the raw key or export it in the launching environment`,
    illegalCharacters: `contains characters no HTTP header can carry; set ${reference} to the raw key alone`,
  };
  return `${owner}: the API key resolved from ${reference} ${defect[reason]}`;
}

function validateBaseUrl(value: string, field: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field} must be an HTTP(S) URL`);
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(`${field} must be an HTTP(S) URL without credentials`);
  }
  return value;
}

class DeploymentError extends Error {
  constructor(cause: unknown) {
    super("unresolved deployment", { cause });
  }
}

/**
 * The `deepseekAuth` service.
 */
export class DeepSeekAuthService extends Service {
  static provide = "deepseekAuth";

  private readonly credentials: CredentialStore;
  private readonly account: Pick<AccountService, "authorizationHeaders"> | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly officialBaseUrl: string;
  private readonly baseUrlEnv: string;
  private readonly connections = new Map<
    DeepSeekAuthKind,
    { route: string; connection: () => DeepSeekAuthConnection }
  >();

  constructor(ctx: Context, options: DeepSeekAuthOptions) {
    super(ctx);
    if (options.credentials === undefined) {
      throw new TypeError("DeepSeekAuthService requires a CredentialStore.");
    }
    this.credentials = options.credentials;
    this.account = options.account;
    this.env = options.env ?? process.env;
    this.officialBaseUrl = validateBaseUrl(
      options.officialBaseUrl ?? OFFICIAL_BASE_URL,
      "officialBaseUrl",
    );
    this.baseUrlEnv = options.baseUrlEnv ?? DEEPSEEK_BASE_URL_ENV;
  }

  /**
   * Connect the deployment a model route's settings name for one kind.
   * Call from within `ctx.effect()`.
   */
  connect(
    kind: DeepSeekAuthKind,
    route: string,
    connection: () => DeepSeekAuthConnection,
  ): () => void {
    if (this.connections.has(kind)) {
      throw new DeepSeekAuthError(
        "DUPLICATE_CONNECTION",
        `deepseek-auth: the ${kind} deployment is already connected.`,
      );
    }
    const record = { route, connection };
    this.connections.set(kind, record);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      if (this.connections.get(kind) === record) this.connections.delete(kind);
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** The kind connected under a model route, if any. */
  routeKind(route: string | undefined): DeepSeekAuthKind | undefined {
    for (const [kind, connected] of this.connections) {
      if (connected.route === route) return kind;
    }
    return undefined;
  }

  /** Candidate kinds in billing order without reading a credential. */
  candidates(request: DeepSeekAuthRequest): (DeepSeekAuthCandidate | DeepSeekAuthUnresolved)[] {
    return this.order(request)
      .filter((kind) => request.accepts.includes(kind))
      .flatMap((kind) => this.candidate(kind, request));
  }

  /** Release the first candidate that has a credential. */
  async authorize(
    request: DeepSeekAuthRequest,
    signal?: AbortSignal,
  ): Promise<DeepSeekAuthorization | undefined> {
    for (const candidate of this.candidates(request)) {
      if ("unresolved" in candidate) {
        throw new DeepSeekAuthError(
          "UNRESOLVED_CONNECTION",
          `deepseek-auth: the ${candidate.kind} ${candidate.unresolved} does not resolve: ${String(candidate.error)}`,
          { cause: candidate.error },
        );
      }
      const authorization = await candidate.resolve(signal);
      if (authorization !== undefined) return authorization;
    }
    return undefined;
  }

  private order(request: DeepSeekAuthRequest): DeepSeekAuthKind[] {
    const billing = request.billing ?? "auto";
    if (billing !== "auto") return [billing];
    switch (this.routeKind(request.route)) {
      case "account":
        return ["account", "api-key"];
      case "api-key":
        return ["api-key"];
      default:
        return ["api-key", "account"];
    }
  }

  private candidate(
    kind: DeepSeekAuthKind,
    request: DeepSeekAuthRequest,
  ): (DeepSeekAuthCandidate | DeepSeekAuthUnresolved)[] {
    let connection: DeepSeekAuthConnection;
    try {
      connection = request.connections?.[kind]
        ?? this.connections.get(kind)?.connection()
        ?? this.unconnected(kind);
    } catch (error) {
      return [{
        kind,
        unresolved: error instanceof DeploymentError ? "deployment" : "connection",
        error: error instanceof DeploymentError ? error.cause : error,
      }];
    }
    let endpoint: string;
    try {
      const deployment = new URL(connection.baseURL);
      if ("path" in request.destination) {
        endpoint = `${deployment.origin}${request.destination.path}`;
      } else {
        const destination = new URL(request.destination.url);
        if (
          destination.origin !== deployment.origin ||
          destination.username !== "" ||
          destination.password !== ""
        ) {
          return [];
        }
        endpoint = request.destination.url;
      }
    } catch (error) {
      return [{ kind, unresolved: "connection", error }];
    }
    return [kind === "api-key" ? this.apiKey(connection, endpoint, request) : this.accountCandidate(endpoint)];
  }

  private unconnected(kind: DeepSeekAuthKind): DeepSeekAuthConnection {
    if (kind === "api-key") return { baseURL: this.officialBaseUrl };
    const configured = this.env[this.baseUrlEnv];
    if (configured === undefined || configured.length === 0) {
      return { baseURL: this.officialBaseUrl };
    }
    try {
      validateBaseUrl(configured, this.baseUrlEnv);
    } catch (error) {
      throw new DeploymentError(error);
    }
    return { baseURL: configured };
  }

  private apiKey(
    connection: DeepSeekAuthConnection,
    endpoint: string,
    request: DeepSeekAuthRequest,
  ): DeepSeekAuthCandidate {
    const reference = connection.reference ?? API_KEY_REFERENCE;
    const owner = connection.owner ?? request.consumer;
    return {
      kind: "api-key",
      endpoint,
      reference,
      configured: async () => (await this.credentials.describe(reference)).configured,
      resolve: async (signal) => {
        signal?.throwIfAborted();
        const resolved = await this.credentials.resolve(reference);
        if (resolved === undefined) return undefined;
        const checked = normalizeApiKey(resolved.value);
        if (!checked.ok) {
          throw new DeepSeekAuthError(
            "INVALID_CREDENTIAL",
            unusableKey(checked.reason, owner, reference),
          );
        }
        const headers: Record<string, string> = {};
        for (const header of request.apiKeyHeaders ?? ["authorization"]) {
          if (header !== "authorization" && header !== "x-api-key") {
            throw new TypeError(`Unsupported DeepSeek API key header "${String(header)}".`);
          }
          headers[header] = header === "authorization" ? `Bearer ${checked.value}` : checked.value;
        }
        return { kind: "api-key", endpoint, reference, headers };
      },
    };
  }

  private accountCandidate(endpoint: string): DeepSeekAuthCandidate {
    const account = this.account;
    return {
      kind: "account",
      endpoint,
      configured: async () => {
        if (account === undefined) return false;
        return Object.keys(await account.authorizationHeaders()).length > 0;
      },
      resolve: async (signal) => {
        signal?.throwIfAborted();
        if (account === undefined) return undefined;
        const headers = await account.authorizationHeaders();
        if (Object.keys(headers).length === 0) return undefined;
        return { kind: "account", endpoint, headers };
      },
    };
  }
}
