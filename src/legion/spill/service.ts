import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import type { SpillOptions, SpillRecord, SpillResult } from "./types.js";

export const DEFAULT_INLINE_LIMIT = 16_000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

function safeId(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return cleaned || randomUuid();
}

function defaultDirectory(): string {
  return path.join(os.homedir(), ".ju6ix-legion", "spill");
}

export class SpillService extends Service {
  static provide = "spill";

  private readonly directory: string;
  private readonly inlineLimit: number;
  private readonly maxBytes: number;

  constructor(ctx: Context, options: SpillOptions = {}) {
    super(ctx);
    this.directory = path.resolve(options.directory ?? defaultDirectory());
    this.inlineLimit = Math.max(100, options.inlineLimit ?? DEFAULT_INLINE_LIMIT);
    this.maxBytes = Math.max(this.inlineLimit, options.maxBytes ?? DEFAULT_MAX_BYTES);
  }

  /** Write the complete (bounded) text and return its locator. */
  async save(text: string, key?: string): Promise<SpillRecord> {
    const id = safeId(key ?? randomUuid());
    await fs.mkdir(this.directory, { recursive: true });
    const filePath = path.join(this.directory, `${id}.txt`);
    const temporary = `${filePath}.${randomUuid()}.tmp`;
    try {
      await fs.writeFile(temporary, text.slice(0, this.maxBytes), "utf8");
      await fs.rename(temporary, filePath);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
    const size = Buffer.byteLength(text.slice(0, this.maxBytes), "utf8");
    this.ctx.emit("spill/written", { path: filePath, size });
    return { id, path: filePath, size, createdAt: Date.now() };
  }

  async spill(text: string, key?: string): Promise<SpillResult> {
    if (text.length <= this.inlineLimit) {
      return { text, spilled: false, originalLength: text.length };
    }
    const record = await this.save(text, key);
    const filePath = record.path;
    const head = Math.floor(this.inlineLimit * 0.6);
    const tail = Math.max(0, this.inlineLimit - head - 120);
    const preview = `${text.slice(0, head)}\n... [spilled ${text.length} chars to ${filePath}] ...\n${tail > 0 ? text.slice(-tail) : ""}`;
    return { text: preview, spilled: true, path: filePath, originalLength: text.length };
  }

  async read(filePath: string): Promise<string> {
    return fs.readFile(path.resolve(filePath), "utf8");
  }

  async readRange(filePath: string, offset: number, length: number): Promise<string> {
    const text = await this.read(filePath);
    const start = Math.max(0, Math.floor(offset));
    const count = Math.max(0, Math.floor(length));
    return text.slice(start, start + count);
  }

  async list(): Promise<SpillRecord[]> {
    try {
      const names = await fs.readdir(this.directory);
      const records: SpillRecord[] = [];
      for (const name of names) {
        if (!name.endsWith(".txt")) continue;
        const filePath = path.join(this.directory, name);
        const stat = await fs.stat(filePath);
        records.push({ id: name.slice(0, -4), path: filePath, size: stat.size, createdAt: Math.floor(stat.mtimeMs) });
      }
      return records.sort((a, b) => b.createdAt - a.createdAt);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async delete(filePath: string): Promise<void> {
    await fs.rm(path.resolve(filePath), { force: true });
  }
}
