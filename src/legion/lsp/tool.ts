/**
 * Model-facing `lsp` tool.
 *
 * Actions map directly onto {@link LspService}. Positions are one-based in the
 * schema (line 1, column 1) and converted to the protocol's zero-based form.
 *
 * @module legion/lsp/tool
 */

import type { LegionTool } from "../tools/registry.js";
import { asObject, optionalInt, optionalString, InputError, requiredString } from "../../tools/input.js";
import { displayPath, resolveAccessPath } from "../../tools/paths.js";
import type { LspService } from "./service.js";
import type { LspDiagnostic, LspLocation } from "./types.js";
import { languageIdForPath, pathToUri, uriToPath } from "./uri.js";

function requiredPositiveInt(input: Record<string, unknown>, key: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new InputError(`"${key}" must be a positive integer`);
  }
  return value;
}

function severityLabel(severity: number): string {
  return severity === 1 ? "error" : severity === 2 ? "warning" : severity === 3 ? "info" : "hint";
}

function formatDiagnostic(cwd: string, diagnostic: LspDiagnostic): string {
  const where = diagnostic.uri.startsWith("file:")
    ? displayPath(cwd, uriToPath(diagnostic.uri))
    : diagnostic.uri;
  const line = diagnostic.range.start.line + 1;
  const column = diagnostic.range.start.character + 1;
  const code = diagnostic.code === undefined ? "" : ` [${String(diagnostic.code)}]`;
  const source = diagnostic.source === undefined ? "" : ` (${diagnostic.source})`;
  return `${where}:${line}:${column}: ${severityLabel(diagnostic.severity)}: ${diagnostic.message}${code}${source}`;
}

function formatLocation(cwd: string, location: LspLocation): string {
  const where = location.uri.startsWith("file:")
    ? displayPath(cwd, uriToPath(location.uri))
    : location.uri;
  return `${where}:${location.range.start.line + 1}:${location.range.start.character + 1}`;
}

export function createLspTool(service: LspService): LegionTool {
  return {
    name: "lsp",
    description:
      "Query a configured language server: definitions, hover information, and diagnostics. " +
      "Start/stop servers and synchronize documents as needed.",
    requiresApproval: false,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["list", "status", "start", "stop", "open", "close", "definition", "hover", "diagnostics"],
          required: true,
          description: "Operation to perform.",
        },
        server: {
          type: "string",
          description: "Language-server id, such as typescript.",
        },
        path: {
          type: "string",
          description: "File path, relative to the workspace.",
        },
        line: {
          type: "integer",
          description: "One-based line number for definition/hover.",
        },
        character: {
          type: "integer",
          description: "One-based column for definition/hover; defaults to 1.",
        },
        text: {
          type: "string",
          description: "Unsaved document text for open.",
        },
        language: {
          type: "string",
          description: "Language id override for open.",
        },
        wait_ms: {
          type: "integer",
          description: "How long diagnostics waits for pushed results.",
        },
      },
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const action = requiredString(args, "action");

      if (action === "list") {
        const servers = service.listServers();
        if (servers.length === 0) return { content: "No language servers are configured." };
        return {
          content: servers
            .map((server) => `- ${server.id}: ${server.status}`)
            .join("\n"),
        };
      }

      const server = requiredString(args, "server");

      if (action === "status") {
        const info = service.status(server);
        return {
          content: [
            `server: ${info.id}`,
            `status: ${info.status}`,
            `open documents: ${info.openDocuments}`,
            `diagnostic files: ${info.diagnosticFiles}`,
            ...(info.error === undefined ? [] : [`error: ${info.error}`]),
            `capabilities: ${Object.keys(info.capabilities).sort().join(", ") || "(none)"}`,
          ].join("\n"),
        };
      }

      if (action === "start") {
        const info = await service.startServer(server);
        return { content: `Started ${info.id}: ${info.status}` };
      }

      if (action === "stop") {
        const info = await service.stopServer(server);
        return { content: `Stopped ${info.id}: ${info.status}` };
      }

      const requested = requiredString(args, "path");
      const access = await resolveAccessPath(ctx.cwd, requested, {
        allowOutsideRoots: ctx.allowOutsideRoots,
        allowEntirePc: ctx.allowEntirePc,
      });
      if (access.protected) {
        throw new InputError("Refusing to access a protected credential path.");
      }
      const shown = displayPath(ctx.cwd, access.realPath);
      const uri = pathToUri(access.realPath);

      if (action === "open") {
        const document = await service.openDocument(server, {
          uri,
          text: optionalString(args, "text"),
          languageId: optionalString(args, "language") ?? languageIdForPath(access.realPath),
        });
        return {
          content: `Opened ${shown} (${document.languageId}, version ${document.version}).`,
        };
      }

      if (action === "close") {
        const closed = service.closeDocument(server, uri);
        return { content: closed ? `Closed ${shown}.` : `${shown} was not open.` };
      }

      if (action === "diagnostics") {
        if (!service.isDocumentOpen(server, uri)) {
          await service.openDocument(server, { uri });
        }
        const waitMs = optionalInt(args, "wait_ms", 1_000, 0, 60_000);
        const diagnostics = await service.waitForDiagnostics(server, uri, waitMs);
        if (diagnostics.length === 0) return { content: `No diagnostics reported for ${shown}.` };
        return { content: diagnostics.map((diagnostic) => formatDiagnostic(ctx.cwd, diagnostic)).join("\n") };
      }

      const line = requiredPositiveInt(args, "line");
      const character = optionalInt(args, "character", 1, 1, Number.MAX_SAFE_INTEGER);
      const position = { line: line - 1, character: character - 1 };

      if (action === "definition") {
        const locations = await service.definition(server, uri, position);
        if (locations.length === 0) return { content: `No definition found at ${shown}:${line}:${character}.` };
        return { content: locations.map((location) => formatLocation(ctx.cwd, location)).join("\n") };
      }

      if (action === "hover") {
        const hover = await service.hover(server, uri, position);
        return { content: hover === null ? `No hover information at ${shown}:${line}:${character}.` : hover.contents };
      }

      throw new InputError(`Unknown lsp action "${action}".`);
    },
  };
}
