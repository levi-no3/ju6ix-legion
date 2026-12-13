import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import type { SettingsNamespace, SettingsSnapshot } from "./types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key] as Record<string, unknown>, value);
    } else {
      out[key] = deepClone(value);
    }
  }
  return out;
}

function getPath(values: Record<string, unknown>, dotted: string): unknown {
  let current: unknown = values;
  for (const part of dotted.split(".")) {
    if (!isPlainObject(current)) return undefined;
    current = current[part];
  }
  return current;
}

function setPath(values: Record<string, unknown>, dotted: string, value: unknown): void {
  const parts = dotted.split(".");
  let current: Record<string, unknown> = values;
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index];
    if (!isPlainObject(current[part])) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = deepClone(value);
}

function deletePath(values: Record<string, unknown>, dotted: string): void {
  const parts = dotted.split(".");
  let current: Record<string, unknown> = values;
  for (let index = 0; index < parts.length - 1; index++) {
    const next = current[parts[index]];
    if (!isPlainObject(next)) return;
    current = next;
  }
  delete current[parts[parts.length - 1]];
}

export interface SettingsOptions {
  directory?: string;
  defaults?: Record<string, Record<string, unknown>>;
}

export class SettingsService extends Service {
  static provide = "settings";

  private readonly directory: string;
  private readonly defaults: Map<string, Record<string, unknown>>;
  private readonly values = new Map<string, Record<string, unknown>>();
  private loaded = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: Context, options: SettingsOptions = {}) {
    super(ctx);
    this.directory = path.resolve(options.directory ?? path.join(os.homedir(), ".ju6ix-legion", "settings"));
    this.defaults = new Map(Object.entries(options.defaults ?? {}).map(([k, v]) => [k, deepClone(v)]));
    for (const [ns, vals] of this.defaults) this.values.set(ns, deepClone(vals));
  }

  private fileFor(ns: SettingsNamespace): string {
    const safe = ns.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.directory, `${safe}.json`);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => {}, () => {});
    return run;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    await this.enqueue(async () => {
      if (this.loaded) return;
      try {
        const names = await fs.readdir(this.directory);
        for (const name of names) {
          if (!name.endsWith(".json")) continue;
          try {
            const parsed = JSON.parse(await fs.readFile(path.join(this.directory, name), "utf8")) as Record<string, unknown>;
            const ns = name.slice(0, -5);
            const base = this.values.get(ns) ?? {};
            this.values.set(ns, deepMerge(base, isPlainObject(parsed.values) ? parsed.values : parsed));
          } catch { continue; }
        }
      } catch { /* no settings yet */ }
      this.loaded = true;
    });
  }

  get<T = unknown>(namespace: string, key?: string): T | undefined {
    const values = this.values.get(namespace) ?? {};
    if (!key) return deepClone(values) as T;
    return deepClone(getPath(values, key)) as T | undefined;
  }

  all(namespace: string): Record<string, unknown> {
    return deepClone(this.values.get(namespace) ?? {});
  }

  namespaces(): string[] {
    return [...(this.values.keys())].sort();
  }

  async set(namespace: string, key: string, value: unknown): Promise<void> {
    await this.load();
    const current = this.values.get(namespace) ?? {};
    setPath(current, key, value);
    this.values.set(namespace, current);
    this.ctx.emit("settings/changed", { namespace, key });
    await this.persist(namespace);
  }

  async merge(namespace: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.load();
    const current = deepMerge(this.values.get(namespace) ?? {}, patch);
    this.values.set(namespace, current);
    this.ctx.emit("settings/changed", { namespace });
    await this.persist(namespace);
    return deepClone(current);
  }

  async delete(namespace: string, key?: string): Promise<void> {
    await this.load();
    if (!key) {
      this.values.delete(namespace);
      await fs.rm(this.fileFor(namespace), { force: true }).catch(() => {});
    } else {
      const current = this.values.get(namespace);
      if (current) deletePath(current, key);
      await this.persist(namespace);
    }
    this.ctx.emit("settings/changed", { namespace, key });
  }

  snapshot(namespace: string): SettingsSnapshot {
    return { namespace, values: this.all(namespace), updatedAt: Date.now() };
  }

  async persist(namespace: string): Promise<void> {
    await this.load().catch(() => {});
    await this.enqueue(async () => {
      await fs.mkdir(this.directory, { recursive: true });
      const values = this.values.get(namespace) ?? {};
      const file = this.fileFor(namespace);
      const temporary = `${file}.${randomUuid()}.tmp`;
      try {
        await fs.writeFile(temporary, `${JSON.stringify({ namespace, values, updatedAt: Date.now() }, null, 2)}\n`, "utf8");
        await fs.rename(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
    });
  }
}
