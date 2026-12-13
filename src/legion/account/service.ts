/**
 * DeepSeek account service.
 *
 * A lean port of the reference account provider: PKCE login through the
 * platform auth API, a token retained in {@link CredentialStore}, sanitized
 * profile/balance reads, notification polling, and best-effort logout.
 *
 * @module legion/account/service
 */

import { Buffer } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { credentialKey, type CredentialStore } from "../auth/index.js";
import { AccountError } from "./errors.js";
import {
  isRecord,
  parseBrowserUrl,
  parseExchange,
  parseInitialization,
  parseNotificationBatch,
  parseNotificationContent,
  parseNotificationEvent,
  parseNotificationEventName,
  parseProfile,
  parseToken,
  parseWallets,
  protocolError,
} from "./parsing.js";
import type {
  AccountDetails,
  AccountFetch,
  AccountLinks,
  AccountLoginAttempt,
  AccountLoginOptions,
  AccountLoginResult,
  AccountNotificationBatch,
  AccountNotificationEvent,
  AccountServiceOptions,
  AccountState,
} from "./types.js";

/** Header carrying the platform account token. */
export const ACCOUNT_TOKEN_HEADER = "x-dsh-auth-token";

/** Credential key retaining the account grant. */
export const ACCOUNT_CREDENTIAL_KEY = credentialKey("deepseek", "account");

const DEFAULT_PLATFORM_ORIGIN = "https://platform.deepseek.com";
const DEFAULT_HARNESS_ORIGIN = "https://harness.deepseek.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BODY = 64 * 1024;
const RESERVED_HEADERS = new Set([
  "authorization",
  ACCOUNT_TOKEN_HEADER,
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "content-type",
]);

function normalizeOrigin(value: string, field: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`account: ${field} must be a valid origin.`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new TypeError(`account: ${field} must be an HTTPS origin or loopback HTTP origin.`);
  }
  return url.origin;
}

function normalizeHeaders(values: Readonly<Record<string, string>> | undefined): Record<string, string> {
  if (values === undefined) return {};
  const headers = new Headers();
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(values)) {
    const key = name.toLowerCase();
    if (RESERVED_HEADERS.has(key) || seen.has(key)) {
      throw new TypeError("account: requestHeaders contains a reserved or duplicate header.");
    }
    seen.add(key);
    try {
      headers.set(name, value);
    } catch {
      throw new TypeError("account: requestHeaders contains an invalid header.");
    }
  }
  return Object.fromEntries(headers);
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof AccountError ? error.code : undefined;
}

/**
 * The `account` service.
 */
export class AccountService extends Service {
  static provide = "account";

  private readonly fetchImpl: AccountFetch;
  private readonly credentials: CredentialStore;
  private readonly platformOrigin: string;
  private readonly harnessOrigin: string;
  private readonly requestTimeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly requestHeaders: Readonly<Record<string, string>>;
  private readonly deviceId: string | undefined;
  private readonly clock: () => number;

  constructor(ctx: Context, options: AccountServiceOptions) {
    super(ctx);
    if (typeof options.fetch !== "function") {
      throw new TypeError("AccountService requires an injected fetch implementation.");
    }
    if (options.credentials === undefined) {
      throw new TypeError("AccountService requires a CredentialStore.");
    }
    const timeout = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeout) || timeout < 1) {
      throw new TypeError("AccountService.requestTimeoutMs must be a positive safe integer.");
    }
    const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_BODY;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new TypeError("AccountService.maxResponseBytes must be a positive safe integer.");
    }
    this.fetchImpl = options.fetch;
    this.credentials = options.credentials;
    this.platformOrigin = normalizeOrigin(
      options.platformOrigin ?? DEFAULT_PLATFORM_ORIGIN,
      "platformOrigin",
    );
    this.harnessOrigin = normalizeOrigin(
      options.harnessOrigin ?? DEFAULT_HARNESS_ORIGIN,
      "harnessOrigin",
    );
    this.requestTimeoutMs = timeout;
    this.maxResponseBytes = maxBytes;
    this.requestHeaders = normalizeHeaders(options.requestHeaders);
    this.deviceId = options.deviceId;
    this.clock = options.now ?? Date.now;
  }

  /** Browser links derived from the configured platform origin. */
  links(): AccountLinks {
    return {
      usageUrl: `${this.platformOrigin}/usage`,
      topUpUrl: `${this.platformOrigin}/top_up`,
    };
  }

  /** Whether a token is stored; no network call. */
  async state(): Promise<AccountState> {
    const record = await this.credentials.getRecord(ACCOUNT_CREDENTIAL_KEY);
    const signedIn = record?.kind === "oauth" && typeof record.accessToken === "string" && record.accessToken.length > 0;
    return { status: signedIn ? "signed-in" : "signed-out", links: this.links() };
  }

  /** Begin PKCE login and return the browser destination plus verifier state. */
  async beginLogin(options: AccountLoginOptions): Promise<AccountLoginAttempt> {
    const redirectUri = parseBrowserUrl(options.redirectUri);
    const state = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const payload = await this.requestPlatform(
      "POST",
      `${this.platformOrigin}/auth-api/v0/dsh/auth_init`,
      {
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
        redirect_uri: redirectUri,
        ...(options.locale === undefined ? {} : { locale: options.locale }),
        ...(options.loginSource === undefined ? {} : { login_source: options.loginSource }),
      },
      options.signal,
    );
    const initialization = parseInitialization(payload);
    return {
      authorizeUrl: initialization.authorizeUrl,
      authorizeId: initialization.authorizeId,
      expiresAt: this.clock() + initialization.expiresIn * 1_000,
      state,
      codeVerifier,
      redirectUri,
    };
  }

  /** Exchange a browser callback code and persist the token. */
  async completeLogin(input: {
    code: string;
    attempt: AccountLoginAttempt;
    signal?: AbortSignal;
  }): Promise<AccountLoginResult> {
    if (typeof input.code !== "string" || input.code.trim() === "") {
      throw new AccountError("ACCOUNT_INVALID", "The callback code is missing.");
    }
    const attempt = input.attempt;
    if (typeof attempt.state !== "string" || attempt.state === "") {
      throw new AccountError("ACCOUNT_INVALID", "The login attempt has no state.");
    }
    if (this.clock() >= attempt.expiresAt) {
      throw new AccountError("ACCOUNT_EXPIRED", "The login attempt expired before completion.");
    }
    const payload = await this.requestPlatform(
      "POST",
      `${this.platformOrigin}/auth-api/v0/dsh/auth_exchange`,
      {
        code: input.code,
        code_verifier: attempt.codeVerifier,
        redirect_uri: attempt.redirectUri,
        ...(this.deviceId === undefined ? {} : { device_id: this.deviceId }),
      },
      input.signal,
    );
    const exchange = parseExchange(payload);
    await this.storeToken(exchange.token);
    return {
      status: "signed-in",
      ...(exchange.authorizedUrl === undefined ? {} : { authorizedUrl: exchange.authorizedUrl }),
      ...(exchange.profile === undefined ? {} : { profile: exchange.profile }),
    };
  }

  /** Retain a token obtained out of band and mark the account signed in. */
  async signInWithToken(token: string): Promise<AccountState> {
    await this.storeToken(parseToken(token));
    return this.state();
  }

  /** Remove the token locally, then revoke it remotely on a best-effort basis. */
  async logout(options: { revoke?: boolean; signal?: AbortSignal } = {}): Promise<{ signedOut: true }> {
    const record = await this.credentials.getRecord(ACCOUNT_CREDENTIAL_KEY);
    try {
      await this.credentials.deleteRecord(ACCOUNT_CREDENTIAL_KEY);
    } catch (error) {
      throw new AccountError("ACCOUNT_STORAGE", "The stored account token could not be removed.", {
        cause: error,
      });
    }
    this.ctx.emit("account/changed", { status: "signed-out" });
    if (options.revoke !== false && record?.kind === "oauth") {
      try {
        await this.requestPlatform(
          "POST",
          `${this.platformOrigin}/auth-api/v0/users/logout`,
          undefined,
          options.signal,
          record.accessToken,
        );
      } catch {
        // Local sign-out already succeeded; revocation stays best-effort.
      }
    }
    return { signedOut: true };
  }

  /** Read profile and wallet state independently. */
  async details(options: { signal?: AbortSignal } = {}): Promise<AccountDetails> {
    const token = await this.requireToken();
    const profile = (async () => {
      try {
        const value = await this.authorizedGet(
          `${this.platformOrigin}/auth-api/v0/users/current`,
          token,
          options.signal,
        );
        return { status: "ready" as const, value: parseProfile(value) };
      } catch (error) {
        if (errorCode(error) === "ACCOUNT_EXPIRED") {
          await this.expireToken(token);
          throw error;
        }
        return { status: "failed" as const };
      }
    })();
    const balance = (async () => {
      try {
        const value = await this.authorizedGet(
          `${this.platformOrigin}/api/v0/users/get_user_summary`,
          token,
          options.signal,
        );
        const wallets = parseWallets(value);
        return { status: "ready" as const, value: wallets.normal, bonusWallets: wallets.bonus };
      } catch (error) {
        if (errorCode(error) === "ACCOUNT_EXPIRED") {
          await this.expireToken(token);
          throw error;
        }
        return { status: "failed" as const };
      }
    })();
    const [profileResult, balanceResult] = await Promise.all([profile, balance]);
    return { profile: profileResult, balance: balanceResult };
  }

  /** Read unconsumed notifications from the harness origin. */
  async notifications(signal?: AbortSignal): Promise<AccountNotificationBatch> {
    const token = await this.requireToken();
    const payload = await this.authorizedGet(
      `${this.harnessOrigin}/api/v0/users/notifications/list`,
      token,
      signal,
    );
    return parseNotificationBatch(payload);
  }

  /** Read localized notification content by id. */
  async notificationContent(id: string, signal?: AbortSignal): Promise<ReturnType<typeof parseNotificationContent>> {
    if (typeof id !== "string" || id === "") {
      throw new AccountError("ACCOUNT_INVALID", "A notification id is required.");
    }
    const token = await this.requireToken();
    const payload = await this.authorizedGet(
      `${this.harnessOrigin}/api/v0/users/notifications/content?id=${encodeURIComponent(id)}`,
      token,
      signal,
    );
    return parseNotificationContent(payload, id);
  }

  /** Report one notification interaction. */
  async sendNotificationEvent(
    id: string,
    event: AccountNotificationEvent,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (typeof id !== "string" || id === "") {
      throw new AccountError("ACCOUNT_INVALID", "A notification id is required.");
    }
    const token = await this.requireToken();
    const payload = await this.requestPlatform(
      "POST",
      `${this.harnessOrigin}/api/v0/users/notifications/events`,
      { notification_id: id, type: parseNotificationEventName(event) },
      signal,
      token,
    );
    return parseNotificationEvent(payload);
  }

  /**
   * Headers a caller adds to a DeepSeek request. Empty when signed out; the
   * token itself is never returned by other public methods.
   */
  async authorizationHeaders(): Promise<Record<string, string>> {
    const record = await this.credentials.getRecord(ACCOUNT_CREDENTIAL_KEY);
    if (record?.kind !== "oauth") return {};
    return { [ACCOUNT_TOKEN_HEADER]: record.accessToken };
  }

  private async requireToken(): Promise<string> {
    const record = await this.credentials.getRecord(ACCOUNT_CREDENTIAL_KEY);
    if (record?.kind !== "oauth" || record.accessToken.length === 0) {
      throw new AccountError("ACCOUNT_SIGNED_OUT", "No DeepSeek account is signed in.");
    }
    return record.accessToken;
  }

  private async storeToken(token: string): Promise<void> {
    try {
      await this.credentials.setRecord(ACCOUNT_CREDENTIAL_KEY, {
        kind: "oauth",
        accessToken: token,
        tokenType: "Bearer",
        scope: "account",
      });
    } catch (error) {
      throw new AccountError("ACCOUNT_STORAGE", "The account token could not be stored.", {
        cause: error,
      });
    }
    this.ctx.emit("account/changed", { status: "signed-in" });
  }

  private async expireToken(token: string): Promise<void> {
    try {
      const record = await this.credentials.getRecord(ACCOUNT_CREDENTIAL_KEY);
      if (record?.kind === "oauth" && safeEqual(record.accessToken, token)) {
        await this.credentials.deleteRecord(ACCOUNT_CREDENTIAL_KEY);
        this.ctx.emit("account/expired", {});
        this.ctx.emit("account/changed", { status: "signed-out" });
      }
    } catch {
      // The next request retries removal; the current failure is still expired.
    }
  }

  private authorizedGet(
    url: string,
    token: string,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    return this.requestPlatform("GET", url, undefined, signal, token);
  }

  private async requestPlatform(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    signal: AbortSignal | undefined,
    token?: string,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const headers: Record<string, string> = {
      ...this.requestHeaders,
      accept: "application/json",
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
      ...(token === undefined ? {} : { [ACCOUNT_TOKEN_HEADER]: token }),
    };
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        redirect: "error",
        signal: combined,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new AccountError(
        "ACCOUNT_NO_RESPONSE",
        signal?.aborted
          ? "The account request was cancelled."
          : "The account service could not reach the platform.",
        { cause: error },
      );
    }
    if (response.status === 401 && token !== undefined) {
      await response.body?.cancel().catch(() => undefined);
      throw new AccountError("ACCOUNT_EXPIRED", "The stored account token was rejected.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new AccountError("ACCOUNT_NETWORK", `The platform responded with HTTP ${response.status}.`);
    }
    const text = await this.readBody(response);
    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      throw protocolError("The platform response is not valid JSON.");
    }
    if (!isRecord(payload)) throw protocolError("The platform response envelope is malformed.");
    if (payload.code === 40003 && token !== undefined) {
      throw new AccountError("ACCOUNT_EXPIRED", "The stored account token was rejected.");
    }
    if (payload.code !== 0) {
      throw protocolError(`The platform response failed with code ${String(payload.code)}.`);
    }
    const data = payload.data;
    if (!isRecord(data) || data.biz_code !== 0) {
      throw protocolError("The platform business response is malformed.");
    }
    return data.biz_data;
  }

  private async readBody(response: Response): Promise<string> {
    const body = response.body;
    if (body === null) throw protocolError("The platform returned an empty response body.");
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > this.maxResponseBytes) {
          throw protocolError(`The platform response exceeds ${this.maxResponseBytes} bytes.`);
        }
        chunks.push(next.value);
      }
    } catch (error) {
      if (error instanceof AccountError) throw error;
      throw protocolError("The platform response could not be read.");
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
  }
}
