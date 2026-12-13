import { createHash, randomBytes } from "node:crypto";
import type { CredentialKey } from "./types.js";
import type { AuthorizationFlow, AuthorizationSession } from "./authorization.js";

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
  scope?: string;
}

export interface OAuthTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  token_type?: unknown;
  scope?: unknown;
}

export interface OAuthPkceFlowOptions {
  key: CredentialKey;
  label?: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  redirectUri: string;
  scopes?: readonly string[];
  fetch?: typeof fetch;
  authorizationParams?: Record<string, string>;
}

function base64Url(value: Buffer): string {
  return value.toString("base64url");
}

export interface OAuthPkceSecrets {
  verifier: string;
  challenge: string;
  state: string;
}

export function createOAuthPkceSecrets(): OAuthPkceSecrets {
  const verifier = base64Url(randomBytes(48));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, state: base64Url(randomBytes(24)) };
}

export function oauthAuthorizationUrl(
  options: OAuthPkceFlowOptions,
  secrets: OAuthPkceSecrets,
): string {
  const url = new URL(options.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", options.clientId);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("code_challenge", secrets.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", secrets.state);
  if (options.scopes && options.scopes.length > 0) {
    url.searchParams.set("scope", options.scopes.join(" "));
  }
  for (const [key, value] of Object.entries(options.authorizationParams ?? {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function tokenRecord(payload: OAuthTokenResponse): {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
  scope?: string;
} {
  if (typeof payload.access_token !== "string" || !payload.access_token) {
    throw new Error("OAuth token response did not include access_token.");
  }
  const expiresIn = Number(payload.expires_in);
  return {
    accessToken: payload.access_token,
    ...(typeof payload.refresh_token === "string" && payload.refresh_token
      ? { refreshToken: payload.refresh_token }
      : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0
      ? { expiresAt: Date.now() + expiresIn * 1000 }
      : {}),
    ...(typeof payload.token_type === "string" ? { tokenType: payload.token_type } : {}),
    ...(typeof payload.scope === "string" ? { scope: payload.scope } : {}),
  };
}

async function postToken(
  fetchImpl: typeof fetch,
  tokenEndpoint: string,
  body: URLSearchParams,
  signal: AbortSignal,
): Promise<OAuthTokenResponse> {
  const response = await fetchImpl(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal,
  });
  if (!response.ok) {
    throw new Error(`OAuth token exchange failed with HTTP ${response.status}.`);
  }
  return (await response.json()) as OAuthTokenResponse;
}

export function createOAuthPkceFlow(options: OAuthPkceFlowOptions): AuthorizationFlow {
  const fetchImpl = options.fetch ?? fetch;
  return {
    key: options.key,
    label: options.label ?? "OAuth",
    methods: [{ id: "pkce", label: "Sign in with browser" }],
    async run(session: AuthorizationSession): Promise<void> {
      const secrets = createOAuthPkceSecrets();
      session.notify({
        message: "Open this URL to authorize, then paste the returned code.",
        url: oauthAuthorizationUrl(options, secrets),
        code: secrets.state,
      });
      const code = (await session.prompt({
        message: "Paste the authorization code:",
        secret: true,
      })).trim();
      if (!code) throw new Error("Authorization code was empty.");
      const payload = await postToken(
        fetchImpl,
        options.tokenEndpoint,
        new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: options.clientId,
          redirect_uri: options.redirectUri,
          code_verifier: secrets.verifier,
        }),
        session.signal,
      );
      await session.commit({ kind: "oauth", ...tokenRecord(payload) });
    },
  };
}

export interface OAuthRefreshOptions {
  clientId: string;
  tokenEndpoint: string;
  refreshToken: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

export async function refreshOAuthToken(
  options: OAuthRefreshOptions,
): Promise<OAuthTokenSet> {
  const fetchImpl = options.fetch ?? fetch;
  const payload = await postToken(
    fetchImpl,
    options.tokenEndpoint,
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: options.refreshToken,
      client_id: options.clientId,
    }),
    options.signal ?? new AbortController().signal,
  );
  return tokenRecord(payload);
}
