/**
 * API gateway vocabulary.
 *
 * Controllers declare plain route descriptors; the gateway owns matching,
 * body decoding, authentication, access decisions, and error framing.
 *
 * @module legion/api/types
 */

/** The caller a request is executed for. */
export type ApiPrincipal =
  | { readonly kind: "owner"; readonly id: "owner" }
  | { readonly kind: string; readonly id: string };

/** One resource an access decision addresses. */
export interface ApiResource {
  /** Resource kind (`session`, `workspace`, `job`, `global`). */
  kind: string;
  /** Resource identity; `global` for global resources. */
  id: string;
}

/** Everything a route handler may read. */
export interface ApiRouteContext {
  /** The original Fetch request. */
  request: Request;
  /** Parsed request URL. */
  url: URL;
  /** Decoded path parameters. */
  params: Record<string, string>;
  /** Parsed query string. */
  query: Record<string, string>;
  /** Convenience accessor for the original query string. */
  searchParams: URLSearchParams;
  /** Parsed JSON body, `undefined` for an empty body. */
  body: unknown;
  /** Authenticated principal. */
  principal: ApiPrincipal;
  /** Cancels when the client disconnects or the host server aborts. */
  signal: AbortSignal;
}

/** Access metadata for one route. */
export interface ApiRouteAccess {
  /** Stable action name checked by the remote-access policy. */
  action: string;
  /** Resolve touched resources; omitted means the `global` resource. */
  resources?: (context: ApiRouteContext) => readonly ApiResource[];
}

/** One registered endpoint. */
export interface ApiRoute {
  method: string;
  /** Path template with `:param` segments. */
  path: string;
  /** Executes the endpoint; the result is JSON-encoded. */
  handler(context: ApiRouteContext): Promise<unknown> | unknown;
  /** Required for non-owner principals. */
  access?: ApiRouteAccess;
}

/** Construction options for {@link ApiGateway}. */
export interface ApiGatewayOptions {
  /**
   * Owner token. When configured, requests must present it as
   * `Authorization: Bearer <token>` or `x-ju6ix-token`. When omitted, every
   * request is treated as the owner (loopback desktop default).
   */
  token?: string;
  /** Additional tokens mapped to delegate principal ids. */
  delegates?: Readonly<Record<string, string>>;
  /** Optional access policy consulted for delegate principals. */
  remoteAccess?: {
    decide(request: {
      principal: ApiPrincipal;
      action: string;
      resources: readonly ApiResource[];
    }): { allowed: boolean; reason?: string };
  };
  /** Bounds request body decoding; defaults to 1 MiB. */
  maxBodyBytes?: number;
}

/** A controller contribution: routes plus an optional disposer. */
export interface ApiContribution {
  routes: readonly ApiRoute[];
  dispose?: () => void;
}

/** Wire error body. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}
