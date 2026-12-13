/**
 * Wire-shape validation for account payloads.
 *
 * Platform responses are untrusted: every field is checked, malformed list
 * entries are skipped, and failures carry a stable protocol error.
 *
 * @module legion/account/parsing
 */

import { AccountError } from "./errors.js";
import type {
  AccountNotification,
  AccountNotificationAction,
  AccountNotificationBatch,
  AccountNotificationEvent,
  AccountProfile,
  AccountWallet,
} from "./types.js";

const DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const EVENTS: readonly AccountNotificationEvent[] = ["displayed", "cta_clicked", "dismissed"];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function protocolError(message: string): AccountError {
  return new AccountError("ACCOUNT_PROTOCOL", message);
}

/** Validate a token accepted by the platform header. */
export function parseToken(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || !/^[\x21-\x7e]+$/.test(value)) {
    throw protocolError("The platform returned an invalid account token.");
  }
  return value;
}

/** Validate a browser destination without rewriting it. */
export function parseBrowserUrl(value: unknown): string {
  if (typeof value !== "string") throw protocolError("The platform returned an invalid browser URL.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw protocolError("The platform returned an invalid browser URL.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  ) {
    throw protocolError("The platform returned an unsafe browser URL.");
  }
  return url.href;
}

export function parseProfile(value: unknown): AccountProfile {
  if (!isRecord(value)) throw protocolError("The account profile payload is malformed.");
  const identity = isRecord(value.id_profile) ? value.id_profile : undefined;
  const name = typeof identity?.name === "string" && identity.name !== "" ? identity.name : null;
  const avatarUrl = typeof identity?.picture === "string" && identity.picture !== ""
    ? identity.picture
    : null;
  const contacts = [value.mobile, value.mobile_number, value.email];
  const contact = contacts.find(
    (candidate): candidate is string => typeof candidate === "string" && candidate !== "",
  ) ?? null;
  const id = typeof value.id === "string" && value.id !== "" ? value.id : null;
  return { id, name, contact, avatarUrl };
}

function parseWallet(value: unknown): AccountWallet {
  if (!isRecord(value)) throw protocolError("The account wallet payload is malformed.");
  if (value.currency !== "CNY" && value.currency !== "USD") {
    throw protocolError("The account wallet currency is unsupported.");
  }
  if (typeof value.balance !== "string" || !DECIMAL.test(value.balance)) {
    throw protocolError("The account wallet balance is malformed.");
  }
  return { currency: value.currency, balance: value.balance };
}

export function parseWallets(value: unknown): { normal: AccountWallet[]; bonus: AccountWallet[] } {
  if (!isRecord(value) || !Array.isArray(value.normal_wallets) || !Array.isArray(value.bonus_wallets)) {
    throw protocolError("The account summary payload is malformed.");
  }
  return {
    normal: value.normal_wallets.map(parseWallet),
    bonus: value.bonus_wallets.map(parseWallet),
  };
}

function parseAction(value: unknown): AccountNotificationAction | undefined {
  if (!isRecord(value) || typeof value.label !== "string") return undefined;
  if (value.style !== "primary" && value.style !== "secondary") return undefined;
  if (!isRecord(value.target)) return undefined;
  if (value.target.type === "dismiss") {
    return { label: value.label, style: value.style, target: { type: "dismiss" } };
  }
  if (value.target.type === "app_route" && value.target.name === "account") {
    return {
      label: value.label,
      style: value.style,
      target: { type: "app_route", name: "account" },
    };
  }
  return undefined;
}

function parseNotification(value: unknown): AccountNotification | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.id !== "string" ||
    typeof value.created_at !== "string" ||
    typeof value.title !== "string" ||
    typeof value.body !== "string"
  ) {
    return undefined;
  }
  if (value.display_until !== null && typeof value.display_until !== "string") return undefined;
  if (!Array.isArray(value.actions)) return undefined;
  const actions: AccountNotificationAction[] = [];
  for (const entry of value.actions) {
    const action = parseAction(entry);
    if (action === undefined) return undefined;
    actions.push(action);
  }
  return {
    id: value.id,
    createdAt: value.created_at,
    displayUntil: value.display_until as string | null,
    title: value.title,
    body: value.body,
    actions,
    ...(value.data === undefined ? {} : { data: value.data }),
  };
}

/** Parse one notification list payload, skipping malformed entries. */
export function parseNotificationBatch(value: unknown): AccountNotificationBatch {
  if (!isRecord(value)) throw protocolError("The notification list payload is malformed.");
  const delay = value.next_poll_after;
  if (typeof delay !== "number" || !Number.isFinite(delay) || delay <= 0) {
    throw protocolError("The notification poll delay is malformed.");
  }
  if (!Array.isArray(value.notifications)) {
    throw protocolError("The notification list payload is malformed.");
  }
  const notifications: AccountNotification[] = [];
  for (const entry of value.notifications) {
    const notification = parseNotification(entry);
    if (notification !== undefined) notifications.push(notification);
  }
  return { nextPollAfterSeconds: delay, notifications };
}

export function parseNotificationContent(value: unknown, expectedId: string): AccountNotification {
  const notification = parseNotification(value);
  if (notification === undefined || notification.id !== expectedId) {
    throw protocolError("The notification content payload is malformed.");
  }
  return notification;
}

export function parseNotificationEvent(value: unknown): boolean {
  if (!isRecord(value) || typeof value.acked !== "boolean") {
    throw protocolError("The notification event payload is malformed.");
  }
  return value.acked;
}

export function parseNotificationEventName(value: string): AccountNotificationEvent {
  if (!EVENTS.includes(value as AccountNotificationEvent)) {
    throw new AccountError("ACCOUNT_INVALID", `Unsupported notification event "${value}".`);
  }
  return value as AccountNotificationEvent;
}

export function parseExchange(value: unknown): { token: string; authorizedUrl?: string; profile?: AccountProfile } {
  if (!isRecord(value)) throw protocolError("The token exchange payload is malformed.");
  const token = parseToken(value.token);
  const result: { token: string; authorizedUrl?: string; profile?: AccountProfile } = { token };
  if (value.authorized_url !== undefined) result.authorizedUrl = parseBrowserUrl(value.authorized_url);
  if (value.user !== undefined) {
    try {
      result.profile = parseProfile(value.user);
    } catch {
      // Optional user data must not discard an otherwise valid authorization.
    }
  }
  return result;
}

export function parseInitialization(value: unknown): {
  authorizeUrl: string;
  authorizeId: string;
  expiresIn: number;
} {
  if (!isRecord(value)) throw protocolError("The authorization payload is malformed.");
  if (typeof value.authorize_id !== "string" || value.authorize_id === "") {
    throw protocolError("The authorization payload is missing its id.");
  }
  if (typeof value.expires_in !== "number" || !Number.isFinite(value.expires_in) || value.expires_in <= 0) {
    throw protocolError("The authorization expiry is malformed.");
  }
  return {
    authorizeUrl: parseBrowserUrl(value.authorize_url),
    authorizeId: value.authorize_id,
    expiresIn: value.expires_in,
  };
}
