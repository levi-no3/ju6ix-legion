/**
 * Safe static frontend file resolution and serving.
 *
 * @module legion/host/static-files
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

export interface StaticFile {
  path: string;
  contentType: string;
  bytes: Buffer;
  etag: string;
}

export interface StaticFileOptions {
  /** Directory served; defaults to `dist/web`. */
  root: string;
  /** Index file for directory requests; defaults to `index.html`. */
  index?: string;
  /** Maximum file size served; defaults to 32 MiB. */
  maxBytes?: number;
  /** SPA fallback to index for extensionless unknown paths. */
  spaFallback?: boolean;
}

function hash(value: string): string {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193) >>> 0;
  }
  return result.toString(16);
}

export class StaticFileService extends Service {
  static provide = "staticFiles";

  private readonly root: string;
  private readonly index: string;
  private readonly maxBytes: number;
  private readonly spaFallback: boolean;

  constructor(ctx: Context, options: StaticFileOptions) {
    super(ctx);
    this.root = path.resolve(options.root);
    this.index = options.index ?? "index.html";
    const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new TypeError("maxBytes must be a positive safe integer.");
    }
    this.maxBytes = maxBytes;
    this.spaFallback = options.spaFallback ?? false;
  }

  /** Map a URL path to a safe absolute file path. */
  resolvePath(urlPath: string): string {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
    } catch {
      throw new Error("The request path is not valid URL encoding.");
    }
    if (decoded.includes("\0")) throw new Error("The request path contains a NUL byte.");
    const normalized = decoded.replace(/\\/g, "/");
    const candidate = path.resolve(this.root, `.${normalized.startsWith("/") ? normalized : `/${normalized}`}`);
    const relative = path.relative(this.root, candidate);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("The request path escapes the static root.");
    }
    return candidate;
  }

  /** Resolve and read one file, applying index and optional SPA fallback. */
  async read(urlPath: string): Promise<StaticFile> {
    let target = this.resolvePath(urlPath);
    let stat;
    try {
      stat = await fs.stat(target);
    } catch {
      if (this.spaFallback && path.extname(target) === "") {
        target = path.join(this.root, this.index);
        stat = await fs.stat(target);
      } else {
        throw new Error(`Static file not found: ${urlPath}`);
      }
    }
    if (stat.isDirectory()) {
      target = path.join(target, this.index);
      stat = await fs.stat(target);
    }
    if (!stat.isFile()) throw new Error(`Not a static file: ${urlPath}`);
    if (stat.size > this.maxBytes) throw new Error(`Static file exceeds ${this.maxBytes} bytes.`);
    const bytes = await fs.readFile(target);
    return {
      path: target,
      contentType: MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream",
      bytes,
      etag: `"${stat.size.toString(16)}-${hash(`${stat.mtimeMs}:${target}`)}"`,
    };
  }
}
