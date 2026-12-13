import type { LegionTool } from "../tools/registry.js";
import {
  asObject,
  capText,
  InputError,
  optionalBool,
  optionalInt,
  optionalString,
  requiredString,
} from "../../tools/input.js";
import type { SessionQueryService } from "./service.js";
import type { SessionExportFormat } from "./types.js";

const EXPORT_FORMATS: readonly SessionExportFormat[] = ["markdown", "jsonl", "json"];
const MAX_TOOL_OUTPUT = 120_000;

/** Read-only tool exposing session listing, search, and export. */
export function createSessionQueryTool(service: SessionQueryService): LegionTool {
  return {
    name: "session_query",
    description:
      "List, search, or export harness session history. Actions: list, search, export.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "search", "export"] },
        text: { type: "string", description: "Literal text to search for." },
        session_id: { type: "string", description: "Restrict search or select an export." },
        format: { type: "string", enum: ["markdown", "jsonl", "json"] },
        limit: { type: "number", minimum: 1, maximum: 500 },
        case_sensitive: { type: "boolean" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const action = args.action;
      const store = ctx?.sessions ?? service.defaultStore;
      if (!store) throw new Error("No session store is available.");

      if (action === "list") {
        const summaries = await service.summaries(store);
        return {
          content: capText(JSON.stringify(summaries, null, 2), MAX_TOOL_OUTPUT),
          summary: `${summaries.length} session(s)`,
        };
      }

      if (action === "search") {
        const text = requiredString(args, "text");
        const sessionId = optionalString(args, "session_id");
        const limit = optionalInt(args, "limit", 50, 1, 500);
        const caseSensitive = optionalBool(args, "case_sensitive", false);
        const hits = await service.search(
          { text, limit, caseSensitive, ...(sessionId ? { sessionId } : {}) },
          store,
        );
        return {
          content: hits.length > 0
            ? capText(JSON.stringify(hits, null, 2), MAX_TOOL_OUTPUT)
            : "(no matches)",
          summary: `${hits.length} hit(s)`,
        };
      }

      if (action === "export") {
        const sessionId = requiredString(args, "session_id");
        const format = (optionalString(args, "format") ?? "markdown") as SessionExportFormat;
        if (!EXPORT_FORMATS.includes(format)) {
          throw new InputError('"format" must be "markdown", "jsonl", or "json".');
        }
        const content = await service.export({ sessionId, format }, store);
        return {
          content: capText(content, MAX_TOOL_OUTPUT),
          summary: `Exported ${sessionId} as ${format}`,
        };
      }

      throw new InputError(`Unknown session_query action "${String(action)}".`);
    },
  };
}
