/**
 * Small host HTTP server used by desktop and headless frontends.
 *
 * Routes are explicit; static files are served through
 * {@link StaticFileService}. Request bodies are bounded, handlers are awaited,
 * and shutdown drains the listening socket.
 *
 * @module legion/host/webserver
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { StaticFileService } from "./static-files.js";

export interface HostRequest {
  method: string;
  url: URL;
  headers: NodeJS.Dict<string | string[]>;
  body: Buffer;
  /** Path parameters captured from `:name` route segments. */
  params: Record<string, string>;
}

export interface HostResponse {
  status?: number;
  headers?: Record<string, string>;
  /** Strings and buffers are sent as-is; other objects are JSON-encoded. */
  body?: string | Buffer | object;
}

export type HostHandler = (
  request: HostRequest,
) => HostResponse | Promise<HostResponse>;

interface Route {
  method: string;
  segments: string[];
  handler: HostHandler;
}

export interface HostWebServerOptions {
  /** Maximum request body bytes; defaults to 1 MiB. */
  maxBodyBytes?: number;
}

export interface HostListenOptions {
  host?: string;
  port?: number;
}

export interface HostAddress {
  host: string;
  port: number;
  url: string;
}

export class HostWebServer extends Service {
  static provide = "hostWebServer";

  private readonly maxBodyBytes: number;
  private readonly routes: Route[] = [];
  private staticFiles: StaticFileService | undefined;
  private server: Server | undefined;
  private address: HostAddress | undefined;

  constructor(ctx: Context, options: HostWebServerOptions = {}) {
    super(ctx);
    const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
      throw new TypeError("maxBodyBytes must be a positive safe integer.");
    }
    this.maxBodyBytes = maxBodyBytes;
  }

  /** Register an exact route or a `:param` template. */
  route(method: string, pathTemplate: string, handler: HostHandler): () => void {
    if (!pathTemplate.startsWith("/")) throw new Error("Route paths must start with \"/\".");
    const segments = pathTemplate.split("/").filter((segment) => segment.length > 0);
    for (const segment of segments) {
      if (segment.startsWith(":") && !/^:[A-Za-z_][A-Za-z0-9_]*$/.test(segment)) {
        throw new Error(`Invalid route parameter "${segment}".`);
      }
    }
    const route: Route = { method: method.toUpperCase(), segments, handler };
    this.routes.push(route);
    return () => {
      const index = this.routes.indexOf(route);
      if (index >= 0) this.routes.splice(index, 1);
    };
  }

  /** Serve unmatched GET/HEAD requests from one static root. */
  useStatic(service: StaticFileService): void {
    this.staticFiles = service;
  }

  /** Start listening; port 0 chooses an ephemeral port. */
  async listen(options: HostListenOptions = {}): Promise<HostAddress> {
    if (this.server !== undefined) throw new Error("The host web server is already running.");
    const server = createServer((request, response) => {
      void this.handle(request, response);
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      server.once("error", onError);
      server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => {
        server.removeListener("error", onError);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The host web server reported no TCP address.");
    }
    this.address = {
      host: options.host ?? "127.0.0.1",
      port: address.port,
      url: `http://${options.host ?? "127.0.0.1"}:${address.port}`,
    };
    this.ctx.emit("host/server-started", this.address);
    return this.address;
  }

  /** Current listening address. */
  listening(): HostAddress | undefined {
    return this.address;
  }

  /** Stop listening and wait for the socket to close. */
  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) return;
    this.server = undefined;
    this.address = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    this.ctx.emit("host/server-stopped");
  }

  private match(method: string, pathname: string): { route: Route; params: Record<string, string> } | undefined {
    const parts = pathname.split("/").filter((segment) => segment.length > 0);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let index = 0; index < parts.length; index += 1) {
        const expected = route.segments[index];
        if (expected.startsWith(":")) {
          try {
            params[expected.slice(1)] = decodeURIComponent(parts[index]);
          } catch {
            matched = false;
            break;
          }
        } else if (expected !== parts[index]) {
          matched = false;
          break;
        }
      }
      if (matched) return { route, params };
    }
    return undefined;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (request.url === undefined) {
        this.send(response, 400, { error: "Missing request URL." });
        return;
      }
      const url = new URL(request.url, "http://host.invalid");
      const method = (request.method ?? "GET").toUpperCase();
      const body = await this.readBody(request);
      const route = this.match(method, url.pathname);
      if (route !== undefined) {
        const result = await route.route.handler({
          method,
          url,
          headers: request.headers,
          body,
          params: route.params,
        });
        this.send(response, result.status ?? 200, result.body, result.headers);
        return;
      }
      if ((method === "GET" || method === "HEAD") && this.staticFiles !== undefined) {
        try {
          const file = await this.staticFiles.read(url.pathname);
          this.send(response, 200, method === "HEAD" ? "" : file.bytes, {
            "content-type": file.contentType,
            etag: file.etag,
            "cache-control": "no-cache",
          });
          return;
        } catch {
          this.send(response, 404, { error: "Not found." });
          return;
        }
      }
      this.send(response, 404, { error: "Not found." });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /body exceeds/i.test(message) ? 413 : 500;
      if (!response.headersSent) this.send(response, status, { error: message });
      else response.destroy();
    }
  }

  private readBody(request: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      request.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > this.maxBodyBytes) {
          reject(new Error(`Request body exceeds ${this.maxBodyBytes} bytes.`));
          request.destroy();
          return;
        }
        chunks.push(chunk);
      });
      request.on("end", () => resolve(Buffer.concat(chunks)));
      request.on("error", reject);
    });
  }

  private send(
    response: ServerResponse,
    status: number,
    body: string | Buffer | object | undefined,
    headers: Record<string, string> = {},
  ): void {
    const payload =
      body === undefined
        ? Buffer.alloc(0)
        : typeof body === "string" || Buffer.isBuffer(body)
          ? body
          : JSON.stringify(body);
    const isJson = body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body);
    response.writeHead(status, {
      ...(isJson ? { "content-type": "application/json; charset=utf-8" } : {}),
      "content-length": Buffer.byteLength(payload),
      ...headers,
    });
    response.end(payload);
  }

  async dispose(): Promise<void> {
    await this.stop();
  }
}
