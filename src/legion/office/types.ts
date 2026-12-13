/**
 * Office document reading and creation without an external office engine.
 *
 * @module legion/office/types
 */

import type { OfficeFormat, ZipReadLimits } from "./zip.js";
import type { OfficeSheet } from "./ooxml.js";

export type { OfficeFormat } from "./zip.js";
export type { OfficeSheet, XlsxSheetInput } from "./ooxml.js";

/** Formats the service can read. */
export const READABLE_FORMATS: readonly OfficeFormat[] = [
  "docx", "xlsx", "pptx", "odt", "ods", "odp", "txt", "md", "csv", "json",
];

/** Formats the service can create. */
export const CREATABLE_FORMATS: readonly OfficeFormat[] = ["docx", "xlsx", "txt", "md", "csv", "json"];

/** Metadata about one document. */
export interface OfficeDocumentInfo {
  /** Absolute path that was read. */
  path: string;
  format: OfficeFormat;
  /** File size in bytes. */
  bytes: number;
}

/** Extracted document content, bounded by the configured limits. */
export interface OfficeReadResult extends OfficeDocumentInfo {
  /** Joined text for word-processing, presentation, or plain-text documents. */
  text?: string;
  /** Worksheets for spreadsheet documents. */
  sheets?: OfficeSheet[];
  /** Per-slide text for presentations. */
  slides?: string[];
  /** Paragraphs, rows, or slides, depending on the format. */
  units: number;
  /** True when text or rows were cut by a configured limit. */
  truncated: boolean;
}

/** Options for {@link OfficeService}. */
export interface OfficeServiceOptions {
  /** Maximum input file size; defaults to 50 MiB. */
  maxInputBytes?: number;
  /** Maximum worksheet rows parsed per sheet; defaults to 20,000. */
  maxRows?: number;
  /** Maximum worksheet columns parsed per sheet; defaults to 500. */
  maxColumns?: number;
  /** Maximum text characters returned by one read; defaults to 200,000. */
  maxChars?: number;
  /** ZIP entry/size limits. */
  zip?: ZipReadLimits;
}

/** Stable failure codes. */
export type OfficeErrorCode =
  | "OFFICE_UNSUPPORTED_FORMAT"
  | "OFFICE_INPUT_TOO_LARGE"
  | "OFFICE_INVALID_DOCUMENT"
  | "OFFICE_NOT_FOUND";

/** Creation request accepted by the service. */
export interface OfficeCreateRequest {
  format: OfficeFormat;
  /** Text for docx/txt/md/csv/json documents. */
  content?: string;
  /** Worksheets for xlsx creation. */
  sheets?: readonly { name: string; rows: readonly (readonly string[])[] }[];
}
