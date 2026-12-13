/**
 * Office document service.
 *
 * Reads DOCX/XLSX/PPTX and ODF archives with the built-in ZIP/XML helpers and
 * creates small DOCX/XLSX/plain-text outputs. No external office engine,
 * runtime dependency, or native addon is required.
 *
 * @module legion/office/service
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { OfficeError } from "./errors.js";
import {
  createDocx,
  createXlsx,
  extractOoxml,
  sheetToCsv,
  type OfficeSheet,
} from "./ooxml.js";
import type {
  OfficeCreateRequest,
  OfficeDocumentInfo,
  OfficeFormat,
  OfficeReadResult,
  OfficeServiceOptions,
} from "./types.js";
import { CREATABLE_FORMATS, READABLE_FORMATS } from "./types.js";

const DEFAULT_MAX_INPUT = 50 * 1024 * 1024;
const DEFAULT_MAX_ROWS = 20_000;
const DEFAULT_MAX_COLUMNS = 500;
const DEFAULT_MAX_CHARS = 200_000;

const ARCHIVE_FORMATS = new Set<OfficeFormat>(["docx", "xlsx", "pptx", "odt", "ods", "odp"]);

/** Infer a supported format from a file extension. */
export function officeFormatOf(filePath: string): OfficeFormat | undefined {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  if ((READABLE_FORMATS as readonly string[]).includes(extension)) {
    return extension as OfficeFormat;
  }
  return undefined;
}

/** Render extracted sheets as bounded CSV text. */
export function sheetsToText(sheets: readonly OfficeSheet[]): string {
  return sheets
    .map((sheet) => `## ${sheet.name}\n${sheetToCsv(sheet.rows)}`)
    .join("\n\n");
}

export class OfficeService extends Service {
  static provide = "office";

  private readonly maxInputBytes: number;
  private readonly maxRows: number;
  private readonly maxColumns: number;
  private readonly maxChars: number;
  private readonly zipLimits: OfficeServiceOptions["zip"];

  constructor(ctx: Context, options: OfficeServiceOptions = {}) {
    super(ctx);
    this.maxInputBytes = positive(options.maxInputBytes, DEFAULT_MAX_INPUT, "maxInputBytes");
    this.maxRows = positive(options.maxRows, DEFAULT_MAX_ROWS, "maxRows");
    this.maxColumns = positive(options.maxColumns, DEFAULT_MAX_COLUMNS, "maxColumns");
    this.maxChars = positive(options.maxChars, DEFAULT_MAX_CHARS, "maxChars");
    this.zipLimits = options.zip;
  }

  /** Read size and format metadata without parsing the document body. */
  async info(filePath: string): Promise<OfficeDocumentInfo> {
    const resolved = path.resolve(filePath);
    const format = officeFormatOf(resolved);
    if (format === undefined) {
      throw new OfficeError(
        "OFFICE_UNSUPPORTED_FORMAT",
        `Unsupported document format: ${path.extname(resolved) || "(no extension)"}.`,
      );
    }
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new OfficeError("OFFICE_NOT_FOUND", `Document not found: ${resolved}`, { cause: error });
      }
      throw error;
    }
    if (!stat.isFile()) {
      throw new OfficeError("OFFICE_INVALID_DOCUMENT", `Not a regular file: ${resolved}`);
    }
    if (stat.size > this.maxInputBytes) {
      throw new OfficeError(
        "OFFICE_INPUT_TOO_LARGE",
        `Document is ${stat.size} bytes, above the ${this.maxInputBytes}-byte limit.`,
      );
    }
    return { path: resolved, format, bytes: stat.size };
  }

  /**
   * Extract text, sheets, or slides from one document.
   * @param filePath - path to read.
   * @param options.sheet - exact worksheet name for a spreadsheet read.
   */
  async read(
    filePath: string,
    options: { sheet?: string; maxChars?: number } = {},
  ): Promise<OfficeReadResult> {
    const info = await this.info(filePath);
    const maxChars = positive(options.maxChars, this.maxChars, "maxChars");
    if (info.bytes === 0) {
      return { ...info, text: "", units: 0, truncated: false };
    }
    const buffer = await fs.readFile(info.path);
    if (ARCHIVE_FORMATS.has(info.format)) {
      const extracted = extractOoxml(buffer, info.format as "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp", {
        maxRows: this.maxRows,
        maxColumns: this.maxColumns,
      });
      let sheets = extracted.sheets;
      if (sheets !== undefined && options.sheet !== undefined) {
        const wanted = options.sheet.trim();
        sheets = sheets.filter((sheet) => sheet.name === wanted);
        if (sheets.length === 0) {
          throw new OfficeError(
            "OFFICE_INVALID_DOCUMENT",
            `Worksheet "${wanted}" was not found.`,
          );
        }
      }
      if (sheets !== undefined) {
        const text = sheetsToText(sheets);
        const capped = cap(text, maxChars);
        return {
          ...info,
          sheets,
          text: capped.text,
          units: sheets.reduce((total, sheet) => total + sheet.rows.length, 0),
          truncated: capped.truncated || extracted.units > this.maxRows * Math.max(1, sheets.length),
        };
      }
      const text = cap(extracted.text ?? "", maxChars);
      return {
        ...info,
        text: text.text,
        ...(extracted.slides === undefined ? {} : { slides: extracted.slides }),
        units: extracted.units,
        truncated: text.truncated,
      };
    }
    const source = buffer.toString("utf8");
    const text = cap(source, maxChars);
    return {
      ...info,
      text: text.text,
      units: source.length === 0 ? 0 : source.split("\n").length,
      truncated: text.truncated,
    };
  }

  /**
   * Create a small document. DOCX and XLSX outputs are valid OOXML packages;
   * plain formats are written as UTF-8 text.
   */
  async create(
    filePath: string,
    request: OfficeCreateRequest,
  ): Promise<OfficeDocumentInfo> {
    const resolved = path.resolve(filePath);
    const format = officeFormatOf(resolved) ?? request.format;
    if (!(CREATABLE_FORMATS as readonly string[]).includes(format)) {
      throw new OfficeError(
        "OFFICE_UNSUPPORTED_FORMAT",
        `Creation of ${format} documents is not supported; use ${CREATABLE_FORMATS.join(", ")}.`,
      );
    }
    let data: Buffer;
    if (format === "docx") {
      data = createDocx(request.content ?? "");
    } else if (format === "xlsx") {
      if (request.sheets === undefined || request.sheets.length === 0) {
        throw new OfficeError(
          "OFFICE_INVALID_DOCUMENT",
          "Creating an XLSX document requires at least one worksheet.",
        );
      }
      data = createXlsx(request.sheets);
    } else {
      data = Buffer.from(request.content ?? "", "utf8");
    }
    if (data.length > this.maxInputBytes) {
      throw new OfficeError(
        "OFFICE_INPUT_TOO_LARGE",
        `Created document is ${data.length} bytes, above the ${this.maxInputBytes}-byte limit.`,
      );
    }
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, data);
    this.ctx.emit("office/created", { path: resolved, format, bytes: data.length });
    return { path: resolved, format, bytes: data.length };
  }
}

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${name} must be a positive safe integer.`);
  }
  return value;
}

function cap(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n... [document truncated ${text.length - maxChars} characters]`,
    truncated: true,
  };
}
