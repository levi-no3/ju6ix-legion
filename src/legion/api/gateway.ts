/**
 * HTTP API gateway.
 *
 * Owns route matching, JSON body decoding, token authentication, remote-access
 * decisions, and error framing. It can serve Fetch `Request` objects directly
 * (tests, embedded runtimes) or mount its routes on {@link HostWebServer}.
 *
 * @module legion/api/gateway
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { HostWebServer } from "../host/webserver.js";
import {
  apiBadRequest,
  apiErrorBody,
  apiErrorStatus,
  apiForbidden,
  apiUnauthorized,
} from "./errors.js";
import type {
  ApiContribution,
  ApiGatewayOptions,
  ApiPrincipal,
  ApiResource,
  ApiRoute,
  ApiRouteContext,
} from "./types.js";

const DEFAULT_MAX_BODY = 1024 * 1024;

interface RegisteredRoute {
  route: ApiRoute;
  segments: string[];
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function tokenEquals(left: string, right: string): boolean {
  return timingSafeEqual(digest(left), digest(right));
}

function splitPath(pathname: string): string[] {
  return pathname.split("/").filter((segment) => segment.length > 0);
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw apiBadRequest("Path contains invalid percent encoding.", "API_INVALID_PATH");
  }
}

function matchRoute(
  segments: readonly string[],
  pathname: string,
): { params: Record<string, string> } | undefined {
  const parts = splitPath(pathname);
  if (parts.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (let index = 0; index < segments.length; index += 1) {
    const expected = segments[index];
    if (expected.startsWith(":")) {
      params[expected.slice(1)] = decodePathSegment(parts[index]);
    } else if (expected !== parts[index]) {
      return undefined;
    }
  }
  return { params };
}

function extractToken(request: Request): string | undefined {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match) return match[1].trim();
  }
  const direct = request.headers.get("x-ju6ix-token");
  return direct === null || direct.trim() === "" ? undefined : direct.trim();
}

function defaultResources(): ApiResource[] {
  return [{ kind: "global", id: "global" }];
}

/**
 * The gateway service (`ctx.api`).
 */
export class ApiGateway extends Service {
  static provide = "api";

  private readonly token: string | undefined;
  private readonly delegates: Readonly<Record<string, string>>;
  private readonly remoteAccess: ApiGatewayOptions["remoteAccess"];
  private readonly maxBodyBytes: number;
  private readonly routes: RegisteredRoute[] = [];

  constructor(ctx: Context, options: ApiGatewayOptions = {}) {
    super(ctx);
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
      throw new TypeError("maxBodyBytes must be a positive safe integer.");
    }
    this.token = options.token;
    this.delegates = options.delegates ?? {};
    this.remoteAccess = options.remoteAccess;
    this.maxBodyBytes = maxBodyBytes;
  }

  /** Register one route. */
  route(route: ApiRoute): () => void {
    if (!route.path.startsWith("/")) {
      throw new Error(`API route "${route.path}" must start with "/".`);
    }
    const segments = splitPath(route.path);
    for (const segment of segments) {
      if (segment.startsWith(":") && !/^:[A-Za-z_][A-Za-z0-9_]*$/.test(segment)) {
        throw new Error(`Invalid API route parameter "${segment}".`);
      }
    }
    const entry: RegisteredRoute = { route, segments };
    this.routes.push(entry);
    this.ctx.emit("api/routes-updated", this.routes.length);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      const index = this.routes.indexOf(entry);
      if (index >= 0) this.routes.splice(index, 1);
      this.ctx.emit("api/routes-updated", this.routes.length);
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Register a controller contribution and dispose it with the gateway. */
  contribute(contribution: ApiContribution): () => void {
    const disposers = contribution.routes.map((route) => this.route(route));
    if (contribution.dispose !== undefined) disposers.push(contribution.dispose);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      for (const item of disposers.reverse()) item();
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Registered routes in registration order. */
  list(): ApiRoute[] {
    return this.routes.map((entry) => entry.route);
  }

  /** Authenticate and dispatch one Fetch request. */
  async handle(request: Request): Promise<Response> {
    let principal: ApiPrincipal;
    try {
      principal = this.authenticate(request);
    } catch (error) {
      return this.errorResponse(error);
    }

    const url = new URL(request.url);
    for (const entry of this.routes) {
      if (entry.route.method.toUpperCase() !== request.method.toUpperCase()) continue;
      const matched = matchRoute(entry.segments, url.pathname);
      if (matched === undefined) continue;
      try {
        const body = await this.readBody(request);
        const context: ApiRouteContext = {
          request,
          url,
          params: matched.params,
          query: Object.fromEntries(url.searchParams),
          searchParams: url.searchParams,
          body,
          principal,
          signal: request.signal,
        };
        this.authorize(entry.route, context);
        const result = await entry.route.handler(context);
        if (result instanceof Response) return result;
        if (result === undefined) {
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      } catch (error) {
        return this.errorResponse(error);
      }
    }
    return new Response(
      JSON.stringify({ error: { code: "API_NOT_FOUND", message: "No route matches this request." } }),
      { status: 404, headers: { "content-type": "application/json; charset=utf-8" } },
    );
  }

  /**
   * Mount every currently registered route on a host web server.
   * Routes added later need another call.
   */
  attach(server: HostWebServer): () => void {
    const disposers: Array<() => void> = [];
    for (const entry of this.routes) {
      const method = entry.route.method.toUpperCase();
      const path = entry.route.path;
      disposers.push(
        server.route(method, path, async (request) => {
          const response = await this.handle(
            new Request(request.url.href, {
              method: request.method,
              headers: request.headers as Record<string, string>,
              body: request.body.length === 0 ? undefined : request.body,
            }),
          );
          const bytes = Buffer.from(await response.arrayBuffer());
          const headers: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            headers[key] = value;
          });
          return {
            status: response.status,
            headers,
            body: bytes.length === 0 ? undefined : bytes,
          };
        }),
      );
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose();
    };
  }

  private authenticate(request: Request): ApiPrincipal {
    if (this.token === undefined && Object.keys(this.delegates).length === 0) {
      return { kind: "owner", id: "owner" };
    }
    const presented = extractToken(request);
    if (presented === undefined) throw apiUnauthorized();
    if (this.token !== undefined && tokenEquals(presented, this.token)) {
      return { kind: "owner", id: "owner" };
    }
    for (const [token, id] of Object.entries(this.delegates)) {
      if (tokenEquals(presented, token)) return { kind: "delegate", id };
    }
    throw apiUnauthorized("The presented token is not valid.");
  }

  private authorize(route: ApiRoute, context: ApiRouteContext): void {
    if (context.principal.kind === "owner") return;
    if (route.access === undefined) {
      throw apiForbidden("This endpoint is owner-only.");
    }
    if (this.remoteAccess === undefined) {
      throw apiForbidden("No remote-access policy is configured.");
    }
    const resources = route.access.resources?.(context) ?? defaultResources();
    const decision = this.remoteAccess.decide({
      principal: context.principal,
      action: route.access.action,
      resources,
    });
    if (!decision.allowed) {
      throw apiForbidden(decision.reason ?? `Access to ${route.access.action} was denied.`);
    }
  }

  private async readBody(request: Request): Promise<unknown> {
    if (request.method === "GET" || request.method === "HEAD") return undefined;
    const declared = request.headers.get("content-length");
    if (declared !== null && Number(declared) > this.maxBodyBytes) {
      throw apiBadRequest(`Request body exceeds ${this.maxBodyBytes} bytes.`, "API_BODY_TOO_LARGE");
    }
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length > this.maxBodyBytes) {
      throw apiBadRequest(`Request body exceeds ${this.maxBodyBytes} bytes.`, "API_BODY_TOO_LARGE");
    }
    if (bytes.length === 0) return undefined;
    const text = bytes.toString("utf8");
    if (text.trim() === "") return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw apiBadRequest("Request body is not valid JSON.", "API_INVALID_JSON");
    }
  }

  private errorResponse(error: unknown): Response {
    const status = apiErrorStatus(error);
    return new Response(JSON.stringify(apiErrorBody(error)), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
}
