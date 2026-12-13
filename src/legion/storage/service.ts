import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";

export interface JsonStorageOptions {
  directory?: string;
}

function safeKey(key: string): string {
  const cleaned = key.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") throw new Error(`Invalid storage key "${key}".`);
  return cleaned;
}

export class JsonStorageService extends Service {
  static provide = "storage";

  private readonly directory: string;
  private queues = new Map<string, Promise<void>>();

  constructor(ctx: Context, options: JsonStorageOptions = {}) {
    super(ctx);
    this.directory = path.resolve(options.directory ?? path.join(os.homedir(), ".ju6ix-legion", "storage"));
  }

  private fileFor(key: string): string {
    return path.join(this.directory, `${safeKey(key)}.json`);
  }

  private enqueue(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    this.queues.set(key, run.then(() => {}, () => {}));
    return run;
  }

  async read<T = unknown>(key: string): Promise<T | undefined> {
    try {
      const text = await fs.readFile(this.fileFor(key), "utf8");
      return JSON.parse(text) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write(key: string, value: unknown): Promise<void> {
    const file = this.fileFor(key);
    await this.enqueue(key, async () => {
      await fs.mkdir(this.directory, { recursive: true });
      const temporary = `${file}.${randomUuid()}.tmp`;
      try {
        await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
        await fs.rename(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
    });
    this.ctx.emit("storage/written", { key });
  }

  async update<T>(key: string, updater: (current: T | undefined) => T): Promise<T> {
    let result: T | undefined;
    await this.enqueue(key, async () => {
      const current = await this.read<T>(key);
      result = updater(current);
      await fs.mkdir(this.directory, { recursive: true });
      const file = this.fileFor(key);
      const temporary = `${file}.${randomUuid()}.tmp`;
      try {
        await fs.writeFile(temporary, `${JSON.stringify(result, null, 2)}\n`, "utf8");
        await fs.rename(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
    });
    return result as T;
  }

  async delete(key: string): Promise<void> {
    await this.enqueue(key, async () => {
      await fs.rm(this.fileFor(key), { force: true });
    });
  }

  async keys(): Promise<string[]> {
    try {
      const names = await fs.readdir(this.directory);
      return names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async clear(): Promise<void> {
    await fs.rm(this.directory, { recursive: true, force: true });
  }
}
