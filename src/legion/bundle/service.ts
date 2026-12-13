/**
 * Bundle registry and resolution.
 *
 * Inheritance is resolved root-first, rows are merged by id (a later row
 * replaces the whole earlier row), and a preset patch is applied last. The
 * registry never instantiates plugins: it answers which service rows a profile
 * mounts and with what configuration.
 *
 * @module legion/bundle/service
 */

import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import { BUNDLE_PRESETS } from "./presets.js";
import type {
  BundleEntry,
  BundlePatch,
  BundlePreset,
  BundleRegistryOptions,
  ResolvedBundle,
} from "./types.js";

export type BundleErrorCode =
  | "BUNDLE_INVALID"
  | "BUNDLE_DUPLICATE"
  | "BUNDLE_NOT_FOUND"
  | "BUNDLE_CYCLE";

export class BundleError extends HarnessError<BundleErrorCode> {
  constructor(code: BundleErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(code, message, options);
    this.name = "BundleError";
  }
}

const PRESET_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)?$/;
const ENTRY_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

function cloneEntry(entry: BundleEntry): BundleEntry {
  return {
    ...entry,
    ...(entry.config === undefined ? {} : { config: structuredClone(entry.config) }),
  };
}

function asParentList(preset: BundlePreset): readonly string[] {
  if (preset.extends === undefined) return [];
  return typeof preset.extends === "string" ? [preset.extends] : preset.extends;
}

function validatePreset(preset: BundlePreset): void {
  if (!PRESET_ID_PATTERN.test(preset.id)) {
    throw new BundleError("BUNDLE_INVALID", `Invalid bundle id "${preset.id}".`);
  }
  if (!preset.name.trim() || !preset.description.trim()) {
    throw new BundleError("BUNDLE_INVALID", `Bundle "${preset.id}" needs a name and description.`);
  }
  const seen = new Set<string>();
  for (const entry of preset.entries ?? []) validateEntry(preset.id, entry, seen);
  for (const entry of preset.patch?.entries ?? []) validateEntry(preset.id, entry, seen);
}

function validateEntry(presetId: string, entry: BundleEntry, seen?: Set<string>): void {
  if (!ENTRY_ID_PATTERN.test(entry.id)) {
    throw new BundleError("BUNDLE_INVALID", `Bundle "${presetId}" has invalid entry id "${entry.id}".`);
  }
  if (!entry.service.trim()) {
    throw new BundleError("BUNDLE_INVALID", `Bundle "${presetId}" entry "${entry.id}" has no service.`);
  }
  if (seen !== undefined) {
    if (seen.has(entry.id)) {
      throw new BundleError(
        "BUNDLE_INVALID",
        `Bundle "${presetId}" defines entry "${entry.id}" more than once.`,
      );
    }
    seen.add(entry.id);
  }
}

function mergeEntries(rows: Map<string, BundleEntry>, entries: readonly BundleEntry[]): void {
  for (const entry of entries) rows.set(entry.id, cloneEntry(entry));
}

function applyPatch(rows: Map<string, BundleEntry>, patch: BundlePatch, warnings: string[]): void {
  if (patch.entries !== undefined) mergeEntries(rows, patch.entries);
  for (const id of patch.disable ?? []) {
    const existing = rows.get(id);
    if (existing === undefined) {
      warnings.push(`patch disables unknown entry "${id}"`);
      continue;
    }
    rows.set(id, { ...existing, enabled: false });
  }
  for (const id of patch.remove ?? []) {
    if (!rows.delete(id)) warnings.push(`patch removes unknown entry "${id}"`);
  }
}

/**
 * A registry of built-in and application-provided bundles.
 */
export class BundleRegistry extends Service {
  static provide = "bundles";

  private readonly presets = new Map<string, BundlePreset>();

  constructor(ctx: Context, options: BundleRegistryOptions = {}) {
    super(ctx);
    for (const preset of BUNDLE_PRESETS) this.register(preset);
    for (const preset of options.presets ?? []) this.register(preset);
  }

  /** Register one preset; the id must be unique. */
  register(preset: BundlePreset): () => void {
    validatePreset(preset);
    if (this.presets.has(preset.id)) {
      throw new BundleError("BUNDLE_DUPLICATE", `Bundle "${preset.id}" is already registered.`);
    }
    const stored = structuredClone(preset);
    this.presets.set(stored.id, stored);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      if (this.presets.get(stored.id) === stored) this.presets.delete(stored.id);
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Remove a preset by id. */
  unregister(id: string): boolean {
    return this.presets.delete(id);
  }

  /** Look up a preset without resolving inheritance. */
  get(id: string): BundlePreset | undefined {
    const preset = this.presets.get(id);
    return preset === undefined ? undefined : structuredClone(preset);
  }

  /** Preset ids in registration order. */
  list(): string[] {
    return [...this.presets.keys()];
  }

  /** Resolve a preset, its ancestors, and all patches into one row list. */
  resolve(id: string): ResolvedBundle {
    return this.resolveInternal(id, []);
  }

  /** Resolve and return only enabled rows. */
  activeEntries(id: string): BundleEntry[] {
    return this.resolve(id).active;
  }

  private resolveInternal(id: string, stack: readonly string[]): ResolvedBundle {
    if (stack.includes(id)) {
      throw new BundleError(
        "BUNDLE_CYCLE",
        `Bundle inheritance cycle: ${[...stack, id].join(" -> ")}`,
      );
    }
    const preset = this.presets.get(id);
    if (preset === undefined) {
      throw new BundleError("BUNDLE_NOT_FOUND", `Unknown bundle "${id}".`);
    }

    const rows = new Map<string, BundleEntry>();
    const lineage: string[] = [];
    const warnings: string[] = [];

    for (const parentId of asParentList(preset)) {
      const parent = this.resolveInternal(parentId, [...stack, id]);
      mergeEntries(rows, parent.entries);
      for (const name of parent.lineage) {
        if (!lineage.includes(name)) lineage.push(name);
      }
      warnings.push(...parent.warnings);
    }

    mergeEntries(rows, preset.entries ?? []);
    if (preset.patch !== undefined) applyPatch(rows, preset.patch, warnings);
    lineage.push(preset.id);

    const entries = [...rows.values()].map(cloneEntry);
    return {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      lineage,
      entries,
      active: entries.filter((entry) => entry.enabled !== false),
      warnings,
    };
  }
}
