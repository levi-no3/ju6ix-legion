/**
 * Host directory picker.
 *
 * The browse strategy is always available and testable; a desktop shell can
 * inject a native picker. Auto prefers native when one is injected.
 *
 * @module legion/host/directory-picker
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";

export interface DirectoryEntry {
  name: string;
  path: string;
  hidden: boolean;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  entries: DirectoryEntry[];
}

export type DirectoryPickerStrategy = "auto" | "browse" | "native";

export interface DirectoryPickRequest {
  /** Initial or selected directory. */
  path?: string;
  strategy?: DirectoryPickerStrategy;
  /** Include dot-prefixed entries; defaults to true. */
  includeHidden?: boolean;
}

export interface DirectoryPickResult {
  path: string;
  strategy: "browse" | "native";
}

export interface DirectoryPickerOptions {
  /** Injected native folder dialog; omission leaves native unavailable. */
  nativePicker?: (initial?: string) => Promise<string | null>;
  /** Maximum directory entries returned; defaults to 1,000. */
  maxEntries?: number;
  /** Injectable directory reader; tests only. */
  readdir?: typeof fs.readdir;
}

export class DirectoryPickerService extends Service {
  static provide = "directoryPicker";

  private readonly nativePicker: ((initial?: string) => Promise<string | null>) | undefined;
  private readonly maxEntries: number;
  private readonly readdir: typeof fs.readdir;

  constructor(ctx: Context, options: DirectoryPickerOptions = {}) {
    super(ctx);
    this.nativePicker = options.nativePicker;
    const maxEntries = options.maxEntries ?? 1_000;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError("maxEntries must be a positive safe integer.");
    }
    this.maxEntries = maxEntries;
    this.readdir = options.readdir ?? fs.readdir;
  }

  /** Whether an injected native dialog is available. */
  nativeAvailable(): boolean {
    return this.nativePicker !== undefined;
  }

  /** List immediate subdirectories of one directory. */
  async browse(directory: string, options: { includeHidden?: boolean } = {}): Promise<DirectoryListing> {
    const resolved = path.resolve(directory);
    const entries = await this.readdir(resolved, { withFileTypes: true });
    const includeHidden = options.includeHidden ?? true;
    const directories = entries
      .filter((entry) => entry.isDirectory())
      .filter((entry) => includeHidden || !entry.name.startsWith("."))
      .sort((left, right) => left.name.localeCompare(right.name))
      .slice(0, this.maxEntries)
      .map((entry) => ({
        name: entry.name,
        path: path.join(resolved, entry.name),
        hidden: entry.name.startsWith("."),
      }));
    const parent = path.dirname(resolved);
    return {
      path: resolved,
      parent: parent === resolved ? null : parent,
      entries: directories,
    };
  }

  /**
   * Pick a directory. Browse validates an explicit path; auto uses the native
   * dialog when injected, otherwise requires an explicit path.
   */
  async pick(request: DirectoryPickRequest = {}): Promise<DirectoryPickResult | null> {
    const strategy = request.strategy ?? "auto";
    if (strategy === "native" || (strategy === "auto" && this.nativePicker !== undefined)) {
      if (this.nativePicker === undefined) return null;
      const selected = await this.nativePicker(request.path);
      return selected === null ? null : { path: path.resolve(selected), strategy: "native" };
    }
    if (request.path === undefined) return null;
    const resolved = path.resolve(request.path);
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) throw new Error(`Not a directory: ${resolved}`);
    return { path: resolved, strategy: "browse" };
  }
}
