/**
 * DeepSeek account vocabulary.
 *
 * The service never exposes a stored token through its public results; callers
 * that need it use {@link AccountService.authorizationHeaders}.
 *
 * @module legion/account/types
 */

import type { CredentialStore } from "../auth/credentials.js";

/** Injected fetch implementation (tests pass a stub). */
export type AccountFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface AccountServiceOptions {
  /** Fetch implementation used for every platform request. */
  fetch: AccountFetch;
  /** Credential store that retains the account token. */
  credentials: CredentialStore;
  /** Platform origin serving auth/account/logout endpoints. */
  platformOrigin?: string;
  /** Harness origin serving account notifications. */
  harnessOrigin?: string;
  /** Per-request deadline; defaults to 15 seconds. */
  requestTimeoutMs?: number;
  /** Largest accepted response body; defaults to 64 KiB. */
  maxResponseBytes?: number;
  /** Extra deployment headers sent to both origins. */
  requestHeaders?: Readonly<Record<string, string>>;
  /** Optional device identity included in the exchange request. */
  deviceId?: string;
  /** Clock injection for tests. */
  now?: () => number;
}

export type AccountStatus = "signed-out" | "signed-in";

export interface AccountState {
  status: AccountStatus;
  links: AccountLinks;
}

export interface AccountLinks {
  usageUrl: string;
  topUpUrl: string;
}

export interface AccountProfile {
  id: string | null;
  name: string | null;
  contact: string | null;
  avatarUrl: string | null;
}

export interface AccountWallet {
  currency: "CNY" | "USD";
  balance: string;
}

export interface AccountDetails {
  profile:
    | { status: "ready"; value: AccountProfile }
    | { status: "failed" };
  balance:
    | { status: "ready"; value: AccountWallet[]; bonusWallets: AccountWallet[] }
    | { status: "failed" };
}

export type AccountNotificationEvent = "displayed" | "cta_clicked" | "dismissed";

export interface AccountNotificationAction {
  label: string;
  style: "primary" | "secondary";
  target: { type: "app_route"; name: "account" } | { type: "dismiss" };
}

export interface AccountNotification {
  id: string;
  createdAt: string;
  displayUntil: string | null;
  title: string;
  body: string;
  actions: AccountNotificationAction[];
  data?: unknown;
}

export interface AccountNotificationBatch {
  nextPollAfterSeconds: number;
  notifications: AccountNotification[];
}

/** Everything a browser callback needs to finish one sign-in. */
export interface AccountLoginAttempt {
  authorizeUrl: string;
  authorizeId: string;
  expiresAt: number;
  state: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface AccountLoginOptions {
  /** Exact callback URL registered with the platform. */
  redirectUri: string;
  /** UI locale, such as `en` or `zh_CN`. */
  locale?: string;
  /** Optional login source tag passed through to the platform. */
  loginSource?: string;
  signal?: AbortSignal;
}

export interface AccountLoginResult {
  status: "signed-in";
  authorizedUrl?: string;
  profile?: AccountProfile;
}

export type AccountErrorCode =
  | "ACCOUNT_SIGNED_OUT"
  | "ACCOUNT_NO_RESPONSE"
  | "ACCOUNT_NETWORK"
  | "ACCOUNT_PROTOCOL"
  | "ACCOUNT_EXPIRED"
  | "ACCOUNT_STORAGE"
  | "ACCOUNT_INVALID";
