/**
 * Dependency-free extraction and creation of common Office documents.
 *
 * DOCX, XLSX, and PPTX are ZIP containers of XML. The helpers here read the
 * text they carry and can create small valid DOCX/XLSX files without an
 * external office engine.
 *
 * @module legion/office/ooxml
 */

import { Buffer } from "node:buffer";
import { readZip, writeZip, type ZipEntry } from "./zip.js";

/** One worksheet as row-major text values. */
export interface OfficeSheet {
  name: string;
  rows: string[][];
}

/** Extracted text content of one document. */
export interface OfficeExtraction {
  /** Newline-joined text for word-processing and presentation documents. */
  text?: string;
  /** Sheets for spreadsheets. */
  sheets?: OfficeSheet[];
  /** Per-slide text for presentations. */
  slides?: string[];
  /** Paragraph, row, or slide count depending on the format. */
  units: number;
}

const ENTITY: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

/** Decode the five predefined XML entities and numeric references. */
export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replace(/&(amp|lt|gt|quot|apos);/g, (match) => ENTITY[match] ?? match);
}

/** Escape text for insertion into an XML text node or attribute. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizeExtractedText(value: string): string {
  return value
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\t{2,}/g, "\t")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extract visible text from OOXML/ODF markup, turning paragraphs, rows, and
 * cells into newlines and tabs.
 */
export function ooxmlText(xml: string): string {
  let output = "";
  let last = 0;
  const tagPattern = /<(\/?)([A-Za-z0-9_:.-]+)([^>]*)>/g;
  for (const match of xml.matchAll(tagPattern)) {
    output += decodeXmlEntities(xml.slice(last, match.index));
    last = match.index + match[0].length;
    const closing = match[1] === "/";
    const tag = match[2];
    if (tag === "w:tab" || tag === "a:tab") output += "\t";
    else if (tag === "w:br" || tag === "w:cr") output += "\n";
    else if (closing && (tag === "w:p" || tag === "a:p" || tag === "text:p" || tag === "text:h")) {
      output += "\n";
    } else if (closing && (tag === "w:tc" || tag === "table:table-cell")) output += "\t";
    else if (closing && (tag === "w:tr" || tag === "table:table-row")) output += "\n";
  }
  output += decodeXmlEntities(xml.slice(last));
  return normalizeExtractedText(output);
}

/** Extract WordprocessingML text, preserving paragraph breaks. */
export function docxText(xml: string): string {
  return ooxmlText(xml);
}

/** Extract each `<a:t>` run from presentation slide XML. */
export function slideText(xml: string): string {
  const runs: string[] = [];
  for (const match of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
    runs.push(decodeXmlEntities(match[1]));
  }
  return normalizeExtractedText(runs.join("\n"));
}

/** Parse `xl/sharedStrings.xml` into string-table order. */
export function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  for (const match of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
    const text = [...match[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((run) => decodeXmlEntities(run[1]))
      .join("");
    strings.push(text);
  }
  return strings;
}

function columnIndex(reference: string): number {
  const letters = /^[A-Za-z]+/.exec(reference)?.[0] ?? "";
  let value = 0;
  for (const char of letters.toUpperCase()) {
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return Math.max(0, value - 1);
}

function cellValue(attributes: string, body: string, shared: readonly string[]): string {
  const type = /\bt="([^"]*)"/.exec(attributes)?.[1] ?? "n";
  if (type === "inlineStr") {
    return [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((run) => decodeXmlEntities(run[1]))
      .join("");
  }
  const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
  if (raw === undefined) return "";
  const value = decodeXmlEntities(raw);
  if (type === "s") {
    const index = Number(value);
    return Number.isSafeInteger(index) && index >= 0 ? (shared[index] ?? "") : "";
  }
  if (type === "b") return value === "1" ? "TRUE" : "FALSE";
  return value;
}

/**
 * Parse one worksheet XML into row-major values, padding gaps left by sparse
 * cell references and trimming trailing empty cells and rows.
 */
export function parseWorksheet(
  xml: string,
  shared: readonly string[] = [],
  limits: { maxRows?: number; maxColumns?: number } = {},
): string[][] {
  const maxRows = limits.maxRows ?? 20_000;
  const maxColumns = limits.maxColumns ?? 500;
  const rows: string[][] = [];
  for (const match of xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= maxRows) break;
    const row: string[] = [];
    for (const cell of match[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const reference = /\br="([^"]+)"/.exec(cell[1])?.[1];
      const index = reference === undefined ? row.length : columnIndex(reference);
      if (index >= maxColumns) continue;
      while (row.length < index) row.push("");
      row[index] = cellValue(cell[1], cell[2] ?? "", shared);
    }
    while (row.length > 0 && row[row.length - 1] === "") row.pop();
    rows.push(row);
  }
  while (rows.length > 0 && rows[rows.length - 1].length === 0) rows.pop();
  return rows;
}

/** Quote one CSV field when it contains a delimiter, quote, or newline. */
export function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Render a worksheet matrix as RFC-4180-style CSV. */
export function sheetToCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n");
}

/** One worksheet definition accepted by {@link createXlsx}. */
export interface XlsxSheetInput {
  name: string;
  rows: readonly (readonly string[])[];
}

interface WorkbookSheet {
  name: string;
  path: string;
}

function workbookSheets(zip: Map<string, Buffer>): WorkbookSheet[] {
  const workbook = zip.get("xl/workbook.xml")?.toString("utf8") ?? "";
  const relationships =
    zip.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";
  const targets = new Map<string, string>();
  for (const match of relationships.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attributes = match[1];
    const id = /\bId="([^"]+)"/.exec(attributes)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attributes)?.[1];
    if (id !== undefined && target !== undefined) {
      const clean = target.replace(/^\/+/, "").replace(/^xl\//, "");
      targets.set(id, `xl/${clean}`);
    }
  }
  const sheets: WorkbookSheet[] = [];
  let fallback = 1;
  for (const match of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attributes = match[1];
    const name = /\bname="([^"]*)"/.exec(attributes)?.[1];
    if (name === undefined) continue;
    const relation = /\br:id="([^"]+)"/.exec(attributes)?.[1];
    const path =
      (relation === undefined ? undefined : targets.get(relation)) ??
      `xl/worksheets/sheet${fallback}.xml`;
    sheets.push({ name: decodeXmlEntities(name), path });
    fallback += 1;
  }
  if (sheets.length === 0) {
    for (const name of [...zip.keys()].filter((key) => /^xl\/worksheets\/sheet\d+\.xml$/.test(key)).sort()) {
      sheets.push({ name: `Sheet${fallback}`, path: name });
      fallback += 1;
    }
  }
  return sheets;
}

/** Read a DOCX, XLSX, PPTX, ODT, ODS, or ODP archive. */
export function extractOoxml(
  buffer: Buffer,
  format: "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp",
  limits: { maxRows?: number; maxColumns?: number } = {},
): OfficeExtraction {
  const zip = readZip(buffer);
  if (format === "docx") {
    const text = docxText(zip.get("word/document.xml")?.toString("utf8") ?? "");
    return { text, units: text.length === 0 ? 0 : text.split("\n").length };
  }
  if (format === "xlsx") {
    const shared = parseSharedStrings(
      zip.get("xl/sharedStrings.xml")?.toString("utf8") ?? "",
    );
    const sheets = workbookSheets(zip).map((sheet) => ({
      name: sheet.name,
      rows: parseWorksheet(zip.get(sheet.path)?.toString("utf8") ?? "", shared, limits),
    }));
    return { sheets, units: sheets.reduce((total, sheet) => total + sheet.rows.length, 0) };
  }
  if (format === "pptx") {
    const slides = [...zip.keys()]
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((left, right) => {
        const a = Number(/slide(\d+)\.xml$/.exec(left)?.[1] ?? 0);
        const b = Number(/slide(\d+)\.xml$/.exec(right)?.[1] ?? 0);
        return a - b;
      })
      .map((name) => slideText(zip.get(name)?.toString("utf8") ?? ""));
    return { slides, text: slides.join("\n\n"), units: slides.length };
  }
  const content = zip.get("content.xml")?.toString("utf8") ?? "";
  const text = ooxmlText(content);
  return { text, units: text.length === 0 ? 0 : text.split("\n").length };
}

/** Build a minimal but valid DOCX from plain text paragraphs. */
export function createDocx(content: string): Buffer {
  const paragraphs = content.replace(/\r\n/g, "\n").split("\n");
  const body = paragraphs
    .map((line) =>
      line.length === 0
        ? "<w:p/>"
        : `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`,
    )
    .join("");
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${body}</w:body></w:document>`;
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    "</Types>";
  const relationships =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    "</Relationships>";
  return writeZip([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes) },
    { name: "_rels/.rels", data: Buffer.from(relationships) },
    { name: "word/document.xml", data: Buffer.from(document) },
  ]);
}

/** Build a minimal valid XLSX from one or more worksheets. */
export function createXlsx(sheets: readonly XlsxSheetInput[]): Buffer {
  if (sheets.length === 0) throw new Error("At least one worksheet is required.");
  const sheetParts: ZipEntry[] = [];
  const overrides: string[] = [];
  const relationships: string[] = [];
  const workbookSheets: string[] = [];
  sheets.forEach((sheet, index) => {
    const part = `xl/worksheets/sheet${index + 1}.xml`;
    const rows = sheet.rows
      .map((row, rowIndex) => {
        const cells = row
          .map((value, columnIndex) => {
            let letters = "";
            let valueColumn = columnIndex + 1;
            while (valueColumn > 0) {
              const remainder = (valueColumn - 1) % 26;
              letters = String.fromCharCode(65 + remainder) + letters;
              valueColumn = Math.floor((valueColumn - 1) / 26);
            }
            if (value === "") return "";
            return `<c r="${letters}${rowIndex + 1}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
          })
          .join("");
        return `<row r="${rowIndex + 1}">${cells}</row>`;
      })
      .join("");
    const xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `<sheetData>${rows}</sheetData></worksheet>`;
    sheetParts.push({ name: part, data: Buffer.from(xml) });
    overrides.push(
      `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
    relationships.push(
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    );
    workbookSheets.push(
      `<sheet name="${escapeXml(sheet.name || `Sheet${index + 1}`)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    );
  });
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    `${overrides.join("")}</Types>`;
  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    "</Relationships>";
  const workbook =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${workbookSheets.join("")}</sheets></workbook>`;
  const workbookRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `${relationships.join("")}</Relationships>`;
  return writeZip([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes) },
    { name: "_rels/.rels", data: Buffer.from(rootRels) },
    { name: "xl/workbook.xml", data: Buffer.from(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(workbookRels) },
    ...sheetParts,
  ]);
}
