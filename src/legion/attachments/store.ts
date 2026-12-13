import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import { decodeTextBuffer } from "../../tools/text.js";
import { detectImageInfo } from "./image-info.js";
import type { AttachmentId, AttachmentRecord, AttachmentStoreOptions, ImageInfo } from "./types.js";

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const ID_PATTERN = /^[a-f0-9]{64}$/;

function defaultDirectory(): string {
  return path.join(os.homedir(), ".ju6ix-legion", "attachments");
}

function asAttachmentId(value: string): AttachmentId {
  if (!ID_PATTERN.test(value)) throw new Error(`Invalid attachment id "${value}".`);
  return value as AttachmentId;
}

function sanitizeName(name: string): string {
  return name.replace(/[\r\n\t]/g, " ").trim().slice(0, 240) || "attachment";
}

function parseRecord(value: unknown): AttachmentRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    !ID_PATTERN.test(record.id) ||
    typeof record.name !== "string" ||
    typeof record.mimeType !== "string" ||
    typeof record.size !== "number" ||
    typeof record.sha256 !== "string" ||
    typeof record.createdAt !== "number"
  ) {
    return undefined;
  }
  return record as unknown as AttachmentRecord;
}

export class AttachmentStore extends Service {
  static provide = "attachments";

  private readonly directory: string;
  private readonly maxBytes: number;

  constructor(ctx: Context, options: AttachmentStoreOptions = {}) {
    super(ctx);
    this.directory = path.resolve(options.directory ?? defaultDirectory());
    this.maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_BYTES);
  }

  async put(
    data: Uint8Array | string,
    options: { name: string; mimeType?: string },
  ): Promise<AttachmentRecord> {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    if (bytes.length > this.maxBytes) {
      throw new Error(`Attachment exceeds the ${this.maxBytes}-byte limit.`);
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const id = asAttachmentId(sha256);
    const existing = await this.get(id);
    if (existing) return existing;
    await fs.mkdir(this.directory, { recursive: true });
    const record: AttachmentRecord = {
      id,
      name: sanitizeName(options.name),
      mimeType: options.mimeType || "application/octet-stream",
      size: bytes.length,
      sha256,
      createdAt: Date.now(),
    };
    await this.writeAtomic(this.blobPath(id), bytes);
    await this.writeAtomic(this.metaPath(id), Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8"));
    return record;
  }

  async get(id: AttachmentId): Promise<AttachmentRecord | undefined> {
    asAttachmentId(id);
    try {
      const text = await fs.readFile(this.metaPath(id), "utf8");
      return parseRecord(JSON.parse(text));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async read(id: AttachmentId): Promise<Buffer> {
    asAttachmentId(id);
    return fs.readFile(this.blobPath(id));
  }

  async readText(id: AttachmentId): Promise<string> {
    const record = await this.get(id);
    if (!record) throw new Error(`Attachment "${id}" was not found.`);
    if (!isTextMime(record.mimeType)) {
      throw new Error(`Attachment "${id}" is not text (${record.mimeType}).`);
    }
    const decoded = decodeTextBuffer(await this.read(id));
    if (!decoded) throw new Error(`Attachment "${id}" appears to be binary.`);
    return decoded.text;
  }

  async imageInfo(id: AttachmentId): Promise<ImageInfo | undefined> {
    const record = await this.get(id);
    if (!record) throw new Error(`Attachment "${id}" was not found.`);
    return detectImageInfo(await this.read(id));
  }

  async toDataUrl(id: AttachmentId): Promise<string> {
    const record = await this.get(id);
    if (!record) throw new Error(`Attachment "${id}" was not found.`);
    return `data:${record.mimeType};base64,${(await this.read(id)).toString("base64")}`;
  }

  async list(): Promise<AttachmentRecord[]> {
    try {
      const names = await fs.readdir(this.directory);
      const records: AttachmentRecord[] = [];
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        try {
          const record = parseRecord(JSON.parse(await fs.readFile(path.join(this.directory, name), "utf8")));
          if (record) records.push(record);
        } catch {
          // Ignore malformed metadata while listing.
        }
      }
      return records.sort((left, right) => right.createdAt - left.createdAt);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async delete(id: AttachmentId): Promise<void> {
    asAttachmentId(id);
    await fs.rm(this.metaPath(id), { force: true });
    await fs.rm(this.blobPath(id), { force: true });
  }

  private metaPath(id: string): string {
    return path.join(this.directory, `${id}.json`);
  }

  private blobPath(id: string): string {
    return path.join(this.directory, `${id}.bin`);
  }

  private async writeAtomic(file: string, data: Buffer): Promise<void> {
    const temporary = `${file}.${randomUuid()}.tmp`;
    try {
      await fs.writeFile(temporary, data);
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
}

export function isTextMime(mimeType: string): boolean {
  const value = mimeType.toLowerCase();
  return (
    value.startsWith("text/") ||
    value.includes("json") ||
    value.includes("xml") ||
    value.includes("javascript") ||
    value.includes("yaml") ||
    value.includes("toml") ||
    value.includes("x-sh")
  );
}
