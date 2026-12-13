import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type Config } from "./config.js";
import type { SubagentManager } from "./subagents.js";
import { VERSION } from "./version.js";
import { findRunningHarness, openAppWindow } from "./web/browser.js";
import type { ActiveRun, WebContext } from "./web/context.js";
import { HttpError, sendJson } from "./web/http.js";
import { handleApi } from "./web/routes.js";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web");
const DEFAULT_PORT = 4317;

export interface WebServerOptions {
  port?: number;
  open?: boolean;
  cwd: string;
}

export interface WebServerHandle {
  url: string;
  port: number;
  reused: boolean;
  close: () => Promise<void>;
}

class HarnessWebServer implements WebContext {
  config: Config;
  cwd: string;
  activeRuns = new Map<string, ActiveRun>();
  subagentManagers = new Map<string, SubagentManager>();

  private readonly token = randomBytes(24).toString("hex");
  private readonly clients = new Set<ServerResponse>();
  private readonly server: http.Server;
  private port = 0;

  constructor(config: Config, cwd: string) {
    this.config = config;
    this.cwd = cwd;
    this.server = http.createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        if (response.headersSent) {
          response.end();
          return;
        }
        if (error instanceof HttpError) {
          sendJson(response, error.status, { error: error.message });
        } else {
          const message = error instanceof Error ? error.message : String(error);
          sendJson(response, 500, { error: message });
        }
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  broadcast(event: Record<string, unknown> & { type: string }): void {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(data);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  async listen(startPort: number): Promise<number> {
    for (let port = startPort; port < startPort + 10; port++) {
      try {
        await this.listenAt(port);
        this.port = port;
        return port;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    throw new Error(`Could not find a free port between ${startPort} and ${startPort + 9}.`);
  }

  private listenAt(port: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(port, "127.0.0.1");
    });
  }

  async close(): Promise<void> {
    for (const active of this.activeRuns.values()) {
      active.ui.abortPending();
      active.controller.abort();
    }
    for (const manager of this.subagentManagers.values()) {
      manager.abortAll();
    }
    for (const client of this.clients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private authorized(request: IncomingMessage, url: URL): boolean {
    const header = request.headers["x-harness-token"];
    if (typeof header === "string" && header === this.token) return true;
    return url.searchParams.get("token") === this.token;
  }

  private originAllowed(request: IncomingMessage): boolean {
    const origin = request.headers.origin;
    if (!origin) return true;
    return (
      origin === `http://127.0.0.1:${this.port}` ||
      origin === `http://localhost:${this.port}`
    );
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${this.port || DEFAULT_PORT}`);

    if (request.method === "GET" && url.pathname === "/api/ping") {
      sendJson(response, 200, { app: "harness", version: VERSION });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      if (!this.originAllowed(request)) throw new HttpError(403, "Origin not allowed.");
      if (!this.authorized(request, url)) throw new HttpError(401, "Invalid or missing token.");
      if (request.method === "GET" && url.pathname === "/api/events") {
        this.handleEvents(request, response);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/shutdown") {
        sendJson(response, 200, { ok: true });
        setTimeout(() => {
          void this.close().finally(() => process.exit(0));
        }, 150);
        return;
      }
      await handleApi(this, request, response, url);
      return;
    }

    await this.serveStatic(request, response, url);
  }

  private handleEvents(request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write(": connected\n\n");
    this.clients.add(response);

    const heartbeat = setInterval(() => {
      try {
        response.write(": ping\n\n");
      } catch {
        this.clients.delete(response);
      }
    }, 15_000);

    const cleanup = (): void => {
      clearInterval(heartbeat);
      this.clients.delete(response);
    };
    request.on("close", cleanup);
    response.on("close", cleanup);
  }

  private async serveStatic(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new HttpError(405, "Method not allowed.");
    }

    let file = "";
    let contentType = "";
    if (url.pathname === "/" || url.pathname === "/index.html") {
      file = "index.html";
      contentType = "text/html; charset=utf-8";
    } else if (url.pathname === "/app.js") {
      file = "app.js";
      contentType = "text/javascript; charset=utf-8";
    } else if (url.pathname === "/styles.css") {
      file = "styles.css";
      contentType = "text/css; charset=utf-8";
    } else if (url.pathname === "/brand-icon.png") {
      file = "brand-icon.png";
      contentType = "image/png";
    } else if (url.pathname === "/favicon.ico") {
      file = "ju6ix-legion-round.ico";
      contentType = "image/x-icon";
    } else if (url.pathname.startsWith("/fonts/")) {
      const fontName = path.basename(decodeURIComponent(url.pathname.slice("/fonts/".length)));
      if (!fontName || fontName.includes("..")) throw new HttpError(404, "Not found.");
      file = path.join("fonts", fontName);
      if (fontName.endsWith(".otf")) contentType = "font/otf";
      else if (fontName.endsWith(".ttf")) contentType = "font/ttf";
      else if (fontName.endsWith(".woff2")) contentType = "font/woff2";
      else if (fontName.endsWith(".woff")) contentType = "font/woff";
      else throw new HttpError(404, "Not found.");
    } else {
      throw new HttpError(404, "Not found.");
    }

    let content: Buffer | string;
    try {
      content = await fs.readFile(path.join(WEB_DIR, file));
    } catch {
      throw new HttpError(500, `Missing web asset: ${file}`);
    }
    if (file === "index.html") {
      content = content
        .toString("utf8")
        .replaceAll("__HARNESS_TOKEN__", this.token)
        .replaceAll("__HARNESS_VERSION__", VERSION);
    }

    response.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self';",
    });
    if (request.method === "HEAD") response.end();
    else response.end(content);
  }
}

export async function startWebServer(options: WebServerOptions): Promise<WebServerHandle> {
  const startPort = options.port ?? DEFAULT_PORT;
  const existingPort = await findRunningHarness(startPort);
  if (existingPort) {
    const url = `http://127.0.0.1:${existingPort}/`;
    if (options.open !== false) openAppWindow(url);
    return { url, port: existingPort, reused: true, close: async () => {} };
  }

  const loaded = await loadConfig();
  for (const warning of loaded.warnings) {
    console.warn(`Ju6ix Legion 1.0: ${warning}`);
  }
  const resolvedCwd = path.resolve(options.cwd);
  const stat = await fs.stat(resolvedCwd).catch(() => null);
  const cwd = stat?.isDirectory() ? resolvedCwd : process.cwd();
  const app = new HarnessWebServer(loaded.config, cwd);
  const port = await app.listen(startPort);
  const url = `http://127.0.0.1:${port}/`;
  if (options.open !== false) openAppWindow(url);
  return { url, port, reused: false, close: () => app.close() };
}


