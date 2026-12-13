import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { isLocalUrl } from "../config.js";
import type { Tool, ToolResult } from "../types.js";
import { asObject, capText, InputError, rawString, requiredString } from "./input.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function htmlToText(html: string): string {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";

  let value = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  value = value.replace(
    /<\/?(?:p|div|li|h[1-6]|tr|section|article|header|footer|blockquote|pre|br)\b[^>]*>/gi,
    "\n",
  );
  value = value.replace(/<[^>]+>/g, " ");
  value = decodeEntities(value);
  value = value
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return title ? `Title: ${title}\n\n${value}` : value;
}

export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const parts = address.split(".").map(Number);
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(address)) {
    const value = address.toLowerCase();
    if (value === "::" || value === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/.test(value)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(value)) return true;
    if (/^ff[0-9a-f]{2}:/.test(value)) return true;
    if (value.startsWith("::ffff:")) return true;
    return false;
  }
  return true;
}

export function assertFetchableUrl(url: URL, allowLocal: boolean): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InputError("Only http and https URLs are supported.");
  }
  if (url.username || url.password) {
    throw new InputError("URLs with embedded credentials are not supported.");
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  if (!allowLocal && port !== "80" && port !== "443") {
    throw new InputError("Non-standard ports are blocked for web fetches.");
  }
  if (!allowLocal && (isLocalUrl(url.toString()) || url.hostname.endsWith(".local"))) {
    throw new InputError("Local and private network URLs are blocked. Set allowLocalFetch to opt in.");
  }
  if (!allowLocal && net.isIP(url.hostname) && isPrivateAddress(url.hostname)) {
    throw new InputError("Private network URLs are blocked. Set allowLocalFetch to opt in.");
  }
}

interface FetchResponse {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  truncated: boolean;
  url: string;
}

function lookupAllowed(
  allowLocal: boolean,
): (hostname: string, options: unknown, callback: (error: Error | null, address: string, family: number) => void) => void {
  return (hostname, _options, callback) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) {
        callback(error, "", 0);
        return;
      }
      const records = Array.isArray(addresses) ? addresses : [];
      if (!allowLocal && records.some((record) => isPrivateAddress(record.address))) {
        callback(new Error("DNS resolved to a private address; refusing the request."), "", 0);
        return;
      }
      const first = records[0];
      if (!first) {
        callback(new Error("DNS returned no addresses."), "", 0);
        return;
      }
      callback(null, first.address, first.family);
    });
  };
}

function requestOnce(url: URL, allowLocal: boolean, signal: AbortSignal): Promise<FetchResponse> {
  return new Promise<FetchResponse>((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    let finished = false;
    const request = client.request(
      url,
      {
        method: "GET",
        signal,
        lookup: lookupAllowed(allowLocal) as never,
        headers: {
          "User-Agent": "harness/0.1 (terminal agent)",
          Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.5",
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        const finish = (): void => {
          if (finished) return;
          finished = true;
          resolve({
            status: response.statusCode ?? 0,
            statusText: response.statusMessage ?? "",
            headers: response.headers,
            body: Buffer.concat(chunks),
            truncated,
            url: url.toString(),
          });
        };
        response.on("data", (chunk: Buffer) => {
          if (total >= MAX_BODY_BYTES) return;
          const remaining = MAX_BODY_BYTES - total;
          if (chunk.length > remaining) {
            chunks.push(chunk.subarray(0, remaining));
            total = MAX_BODY_BYTES;
            truncated = true;
            response.destroy();
            finish();
            return;
          }
          chunks.push(chunk);
          total += chunk.length;
        });
        response.on("end", finish);
        response.on("close", finish);
        response.on("error", (error) => {
          if (!finished) reject(error);
        });
      },
    );
    request.setTimeout(30_000, () => request.destroy(new Error("The web request timed out.")));
    request.on("error", reject);
    request.end();
  });
}

export const webFetchTool: Tool = {
  name: "webfetch",
  description:
    "Fetch a URL over HTTP(S) and return readable text. HTML is converted to plain text. Output is size-limited.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "HTTP or HTTPS URL. A missing scheme is treated as HTTPS." },
    },
    required: ["url"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "url") || "url",
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    let raw = requiredString(args, "url").trim();
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;

    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new InputError(`Invalid URL: ${raw}`);
    }
    const allowLocal = Boolean(ctx.allowLocalFetch);
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]);

    let current = url;
    let response: FetchResponse | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      assertFetchableUrl(current, allowLocal);
      response = await requestOnce(current, allowLocal, signal);
      const location = response.headers.location;
      if (response.status >= 300 && response.status < 400 && location) {
        if (hop === MAX_REDIRECTS) throw new Error("Too many redirects.");
        try {
          current = new URL(location, current);
        } catch {
          throw new Error(`Invalid redirect target: ${location}`);
        }
        continue;
      }
      break;
    }

    if (!response) throw new Error("The web request did not return a response.");
    if (response.status < 200 || response.status >= 300) {
      const detail = response.body.toString("utf8").slice(0, 500).replace(/\s+/g, " ").trim();
      throw new Error(
        `HTTP ${response.status} ${response.statusText}${detail ? `: ${detail}` : ""}`,
      );
    }

    const contentType = String(response.headers["content-type"] ?? "");
    const bodyText = response.body.toString("utf8");
    let text = contentType.includes("text/html") ? htmlToText(bodyText) : bodyText;
    if (!text.trim()) text = "(empty response body)";
    text = capText(text, 50_000);

    const header = [
      `URL: ${response.url}`,
      `Content-Type: ${contentType || "unknown"}`,
      response.truncated ? "Note: response body was truncated at 2 MB." : "",
    ]
      .filter(Boolean)
      .join("\n");

    return {
      content: `${header}\n\n${text}`,
      summary: `${response.status} ${response.url}`,
    };
  },
};
