import type { Branded } from "../kernel/brand.js";

export type CredentialRef = Branded<string, "CredentialRef">;
export type CredentialKey = Branded<string, "CredentialKey">;

export interface ApiKeyRecord {
  kind: "api-key";
  key?: string;
  env?: string[];
}

export interface OAuthTokenRecord {
  kind: "oauth";
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
  scope?: string;
}

export type CredentialRecord = ApiKeyRecord | OAuthTokenRecord;

export interface ResolvedCredential {
  value: string;
  source: string;
}

export interface CredentialInfo {
  configured: boolean;
  kind?: CredentialRecord["kind"];
  writable: boolean;
}

export interface CredentialRecordEntry {
  key: CredentialKey;
  kind: CredentialRecord["kind"];
}

export interface CredentialSnapshot {
  refs: Record<string, string>;
  records: Record<string, CredentialRecord>;
}

export interface CredentialStoreOptions {
  env?: NodeJS.ProcessEnv;
  writable?: boolean;
  load?: () => Promise<CredentialSnapshot | undefined>;
  save?: (snapshot: CredentialSnapshot) => Promise<void>;
}

const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/;

export function isCredentialRefName(value: string): boolean {
  return REF_PATTERN.test(value);
}

export function credentialRef(value: string): CredentialRef {
  if (!isCredentialRefName(value)) {
    throw new TypeError(`credential ref "${value}" must match ${String(REF_PATTERN)}`);
  }
  return value as CredentialRef;
}

export function isCredentialKeySegment(value: string): boolean {
  return KEY_SEGMENT_PATTERN.test(value);
}

export function credentialKey(scope: string, id: string): CredentialKey {
  for (const segment of [scope, id]) {
    if (!isCredentialKeySegment(segment)) {
      throw new TypeError(`credential key segment "${segment}" must match ${String(KEY_SEGMENT_PATTERN)}`);
    }
  }
  return `${scope}/${id}` as CredentialKey;
}

export function parseCredentialKey(value: string): CredentialKey {
  const segments = value.split("/");
  if (segments.length !== 2 || !segments[0] || !segments[1]) {
    throw new TypeError(`credential key "${value}" must be "<scope>/<id>"`);
  }
  return credentialKey(segments[0], segments[1]);
}

export function credentialKeyScope(key: CredentialKey): string {
  return key.slice(0, key.indexOf("/"));
}

export function credentialKeyId(key: CredentialKey): string {
  return key.slice(key.indexOf("/") + 1);
}

export function maskSecret(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.length <= 8) return "****";
  return `${value.slice(0, 3)}...${value.slice(-3)}`;
}
