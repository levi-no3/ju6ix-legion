/**
 * Model-facing `connector` tool: list registered services or call one REST
 * operation. Credentials are environment-backed and never accepted as tool
 * arguments.
 *
 * @module legion/connector/tool
 */

import type { LegionTool } from "../tools/registry.js";
import { asObject, InputError, optionalString, requiredString } from "../../tools/input.js";
import type { ConnectorService } from "./service.js";

function optionalObject(
  input: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new InputError(`"${key}" must be an object`);
  }
  return value as Record<string, unknown>;
}

export function createConnectorTool(service: ConnectorService): LegionTool {
  return {
    name: "connector",
    description:
      "List installed service connectors or call one REST operation. " +
      "Credentials come from the connector's configured environment variable.",
    requiresApproval: false,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["list", "call"],
          required: true,
          description: "Operation to perform.",
        },
        connector: {
          type: "string",
          description: "Connector id, such as linear or notion.",
        },
        operation: {
          type: "string",
          description: "Operation name from the connector listing.",
        },
        path: {
          type: "object",
          description: "Path-template values, such as { database_id: \"...\" }.",
        },
        query: {
          type: "object",
          description: "Query-string values; undefined values are omitted.",
        },
        body: {
          type: "object",
          description: "JSON request body.",
        },
      },
    },
    approval(input) {
      const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
      return record.action === "call"
        ? { required: true, reason: "Connector calls can modify remote services." }
        : { required: false };
    },
    async execute(input) {
      const args = asObject(input);
      const action = requiredString(args, "action");
      if (action === "list") {
        const connectors = service.list();
        if (connectors.length === 0) return { content: "No connectors are installed." };
        return {
          content: connectors
            .map(
              (connector) =>
                `- ${connector.id}: ${connector.description}\n  operations: ${connector.operations.join(", ")}`,
            )
            .join("\n"),
        };
      }
      if (action === "call") {
        const connector = requiredString(args, "connector");
        const operation = requiredString(args, "operation");
        const path = optionalObject(args, "path");
        const query = optionalObject(args, "query");
        const body = args.body;
        const result = await service.call(connector, operation, {
          ...(path === undefined ? {} : { path: path as Record<string, string | number> }),
          ...(query === undefined ? {} : { query: query as Record<string, string | number | boolean | undefined> }),
          ...(body === undefined ? {} : { body }),
        });
        const rendered = JSON.stringify(result.body, null, 2);
        return {
          content: `${connector}.${operation} -> ${result.status}${result.truncated ? " (truncated)" : ""}\nURL: ${result.url}\n\n${rendered}`,
        };
      }
      throw new InputError(`unknown connector action "${action}"`);
    },
  };
}
