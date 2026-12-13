/**
 * Minimal, dependency-free ZIP reader/writer used for Office Open XML.
 *
 * Supports stored and deflate entries, rejects encrypted and Zip64 archives,
 * and bounds entry count and total uncompressed bytes so an untrusted document
 * cannot exhaust memory.
 *
 * @module legion/office/zip
 */

import { Buffer } from "node:buffer";
import { inflateRawSync, deflateRawSync } from "node:zlib";

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

export interface ZipReadLimits {
  /** Maximum entries; defaults to 10,000. */
  maxEntries?: number;
  /** Maximum total uncompressed bytes; defaults to 250 MiB. */
  maxUncompressedBytes?: number;
  /** Maximum bytes of one entry; defaults to 100 MiB. */
  maxEntryBytes?: number;
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export type OfficeFormat =
  | "docx" | "xlsx" | "pptx"
  | "odt" | "ods" | "odp"
  | "txt" | "md" | "csv" | "json";

/** Failure raised for an invalid, unsupported, or oversized archive. */
export class ZipError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = "ZipError";
  }
}

function findEnd(buffer: Buffer): number {
  const earliest = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_SIGNATURE) return offset;
  }
  throw new ZipError("The file is not a ZIP archive.");
}

function bounds(buffer: Buffer, start: number, length: number): void {
  if (start < 0 || length < 0 || start + length > buffer.length) {
    throw new ZipError("The archive contains an out-of-range record.");
  }
}

/** Read every entry of a ZIP archive into memory. */
export function readZip(buffer: Buffer, limits: ZipReadLimits = {}): Map<string, Buffer> {
  const maxEntries = limits.maxEntries ?? 10_000;
  const maxUncompressed = limits.maxUncompressedBytes ?? 250 * 1024 * 1024;
  const maxEntry = limits.maxEntryBytes ?? 100 * 1024 * 1024;
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new ZipError("The file is too small to be a ZIP archive.");
  }
  const end = findEnd(buffer);
  bounds(buffer, end, 22);
  const count = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryOffset = buffer.readUInt32LE(end + 16);
  if (count > maxEntries) {
    throw new ZipError(`The archive has ${count} entries, above the ${maxEntries} limit.`);
  }
  if (count === 0xffff || directoryOffset === 0xffffffff) {
    throw new ZipError("ZIP64 archives are not supported.");
  }
  bounds(buffer, directoryOffset, directorySize);
  const entries = new Map<string, Buffer>();
  let cursor = directoryOffset;
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    bounds(buffer, cursor, 46);
    if (buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new ZipError("The archive central directory is corrupt.");
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    bounds(buffer, cursor + 46, nameLength + extraLength + commentLength);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if ((flags & 0x1) !== 0) throw new ZipError(`Entry "${name}" is encrypted.`);
    if (method !== 0 && method !== 8) {
      throw new ZipError(`Entry "${name}" uses unsupported compression method ${method}.`);
    }
    if (uncompressedSize > maxEntry) {
      throw new ZipError(`Entry "${name}" exceeds the ${maxEntry}-byte limit.`);
    }
    total += uncompressedSize;
    if (total > maxUncompressed) {
      throw new ZipError("The archive exceeds its uncompressed-size limit.");
    }
    bounds(buffer, localOffset, 30);
    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new ZipError(`Entry "${name}" has an invalid local header.`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    bounds(buffer, dataOffset, compressedSize);
    const raw = buffer.subarray(dataOffset, dataOffset + compressedSize);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(raw);
    } else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, uncompressedSize) });
      } catch (error) {
        throw new ZipError(`Entry "${name}" could not be decompressed.`, { cause: error });
      }
    }
    if (data.length !== uncompressedSize) {
      throw new ZipError(`Entry "${name}" has an inconsistent size.`);
    }
    entries.set(name, data);
  }
  return entries;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/** Standard ZIP CRC-32 over one byte buffer. */
export function crc32(buffer: Buffer): number {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** Write entries as a ZIP archive, deflating entries that shrink. */
export function writeZip(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (entry.name.length === 0 || entry.name.includes("\0")) {
      throw new ZipError("ZIP entry names must be non-empty and contain no NUL.");
    }
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data);
    const deflated = deflateRawSync(data, { level: 9 });
    const stored = deflated.length >= data.length;
    const payload = stored ? data : deflated;
    const method = stored ? 0 : 8;
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, payload);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + payload.length;
  }
  const directory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, directory, end]);
}
