/**
 * Model-facing `document` tool for reading and creating office files.
 *
 * @module legion/office/tool
 */

import type { LegionTool } from "../tools/registry.js";
import {
  asObject,
  capText,
  InputError,
  optionalInt,
  optionalString,
  requiredString,
} from "../../tools/input.js";
import { displayPath, resolveAccessPath } from "../../tools/paths.js";
import type { OfficeService } from "./service.js";
import { CREATABLE_FORMATS, READABLE_FORMATS } from "./types.js";

const MAX_OUTPUT = 120_000;

/** Parse optional worksheet input for XLSX creation. */
function parseSheets(value: unknown): { name: string; rows: string[][] }[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new InputError('"sheets" must be a non-empty array of worksheet objects');
  }
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new InputError(`"sheets[${index}]" must be an object`);
    }
    const record = entry as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : "";
    if (name.trim().length === 0) {
      throw new InputError(`"sheets[${index}].name" must be a non-empty string`);
    }
    if (!Array.isArray(record.rows)) {
      throw new InputError(`"sheets[${index}].rows" must be an array of rows`);
    }
    const rows = record.rows.map((row, rowIndex) => {
      if (!Array.isArray(row) || row.some((cell) => typeof cell !== "string" && typeof cell !== "number")) {
        throw new InputError(`"sheets[${index}].rows[${rowIndex}]" must be an array of strings or numbers`);
      }
      return row.map((cell) => String(cell));
    });
    return { name, rows };
  });
}

export function createDocumentTool(service: OfficeService): LegionTool {
  return {
    name: "document",
    description:
      "Read or create office documents without an external office engine. " +
      "Reads DOCX, XLSX, PPTX, ODT, ODS, ODP, text, Markdown, CSV, and JSON; " +
      "creates DOCX, XLSX, text, Markdown, CSV, and JSON.",
    requiresApproval: false,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["info", "read", "create"],
          required: true,
          description: "Operation to perform.",
        },
        path: {
          type: "string",
          required: true,
          description: "Document path, relative to the workspace unless allowed elsewhere.",
        },
        sheet: {
          type: "string",
          description: "Exact worksheet name to read from a spreadsheet.",
        },
        format: {
          type: "string",
          enum: [...CREATABLE_FORMATS],
          description: "Output format for create; defaults to the path extension.",
        },
        content: {
          type: "string",
          description: "Plain text content for create.",
        },
        sheets: {
          type: "array",
          description: "Worksheets for XLSX creation, each { name, rows } with rows as string arrays.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", required: true },
              rows: { type: "array", items: { type: "array", items: { type: "string" } } },
            },
          },
        },
        max_chars: {
          type: "integer",
          description: "Maximum text characters returned by read.",
        },
      },
    },
    approval(input) {
      const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
      return record.action === "create"
        ? { required: true, reason: "The document tool writes a file." }
        : { required: false };
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const action = requiredString(args, "action");
      const requested = requiredString(args, "path");
      const access = await resolveAccessPath(ctx.cwd, requested, {
        allowOutsideRoots: ctx.allowOutsideRoots,
        allowEntirePc: ctx.allowEntirePc,
      });
      if (access.protected) {
        throw new InputError("Refusing to access a protected credential path.");
      }
      const shown = displayPath(ctx.cwd, access.realPath);
      if (action === "info") {
        const info = await service.info(access.realPath);
        return {
          content: `Document: ${shown}\nFormat: ${info.format}\nBytes: ${info.bytes}\nReadable: ${READABLE_FORMATS.includes(info.format)}\nCreatable: ${CREATABLE_FORMATS.includes(info.format)}`,
        };
      }
      if (action === "read") {
        const sheet = optionalString(args, "sheet");
        const result = await service.read(access.realPath, {
          ...(sheet === undefined ? {} : { sheet }),
          maxChars: optionalInt(args, "max_chars", 120_000, 1, 1_000_000),
        });
        let content = `Document: ${shown}\nFormat: ${result.format}\nBytes: ${result.bytes}\nUnits: ${result.units}${result.truncated ? "\n(truncated)" : ""}`;
        if (result.sheets !== undefined) {
          content += `\nSheets: ${result.sheets.map((entry) => `${entry.name} (${entry.rows.length} rows)`).join(", ")}`;
        }
        if (result.slides !== undefined) content += `\nSlides: ${result.slides.length}`;
        content += `\n\n${result.text ?? ""}`;
        return { content: capText(content, MAX_OUTPUT) };
      }
      if (action === "create") {
        const ext = requested.includes(".") ? requested.slice(requested.lastIndexOf(".") + 1).toLowerCase() : "";
        const format = (optionalString(args, "format") ?? ext) as (typeof CREATABLE_FORMATS)[number];
        if (!(CREATABLE_FORMATS as readonly string[]).includes(format)) {
          throw new InputError(
            `"format" must be a creatable format (${CREATABLE_FORMATS.join(", ")}) or the path needs one of those extensions`,
          );
        }
        const content = optionalString(args, "content");
        const sheets = parseSheets(args.sheets);
        if (format === "xlsx" && sheets === undefined) {
          throw new InputError('creating XLSX requires "sheets"');
        }
        if (format !== "xlsx" && content === undefined) {
          throw new InputError(`creating ${format} requires "content"`);
        }
        const info = await service.create(access.realPath, {
          format,
          ...(content === undefined ? {} : { content }),
          ...(sheets === undefined ? {} : { sheets }),
        });
        return {
          content: `Created ${shown}: ${info.format}, ${info.bytes} bytes`,
        };
      }
      throw new InputError(`unknown document action "${action}"`);
    },
  };
}
