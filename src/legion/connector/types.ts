/**
 * Connector vocabulary: declarative REST connectors with credential injection.
 *
 * @module legion/connector/types
 */

export type ConnectorMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ConnectorAuth {
  kind: "none" | "bearer" | "header" | "query";
  /** Header or query parameter name for `header`/`query` auth. */
  name?: string;
  /** Environment variable holding the token. */
  env?: string;
}

export interface ConnectorOperation {
  method: ConnectorMethod;
  /** Path template such as `/databases/{database_id}/query`. */
  path: string;
  description: string;
  /** Query parameter names the operation documents. */
  query?: readonly string[];
  /** Whether the operation accepts a JSON body. */
  body?: boolean;
  /** Safe to retry on transient failures; defaults to GET/HEAD. */
  idempotent?: boolean;
}

export interface ConnectorDefinition {
  /** Stable lowercase id, such as `linear`. */
  id: string;
  name: string;
  description: string;
  baseUrl: string;
  auth: ConnectorAuth;
  /** Static headers sent with every request. */
  headers?: Readonly<Record<string, string>>;
  operations: Readonly<Record<string, ConnectorOperation>>;
}

export interface ConnectorCredentials {
  token?: string;
  headers?: Readonly<Record<string, string>>;
  query?: Readonly<Record<string, string>>;
}

export interface ConnectorCallOptions {
  /** Path-template values. */
  path?: Readonly<Record<string, string | number>>;
  /** Query values; undefined entries are omitted. */
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** JSON request body. */
  body?: unknown;
  credentials?: ConnectorCredentials;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface ConnectorCallResult {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  /** Parsed JSON for JSON responses, otherwise text. */
  body: unknown;
  /** Raw text; always present. */
  text: string;
  truncated: boolean;
  /** Credential-redacted final URL. */
  url: string;
}

export interface ConnectorServiceOptions {
  /** Replaceable fetch implementation; tests inject one. */
  fetch?: typeof fetch;
  /** Default deadline; defaults to 30 seconds. */
  timeoutMs?: number;
  /** Default response cap; defaults to 2 MiB. */
  maxBytes?: number;
  /** Environment consulted for credential lookup. */
  env?: NodeJS.ProcessEnv;
}
