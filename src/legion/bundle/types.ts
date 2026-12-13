/**
 * Declarative bundle vocabulary.
 *
 * A bundle is a named list of service rows and patches, derived from the
 * reference `cordis.patch.yml` composition layers. Bundles describe *what* a
 * profile mounts; the kernel loader decides how rows become plugins.
 *
 * @module legion/bundle/types
 */

/** One service row in a bundle. */
export interface BundleEntry {
  /** Stable row identity patches address. */
  id: string;
  /** Legion service name or module specifier. */
  service: string;
  /** Rows default to enabled; a disabled row is kept for documentation. */
  enabled?: boolean;
  /** Service configuration copied verbatim. */
  config?: Record<string, unknown>;
  /** Human note describing why this row is present. */
  note?: string;
}

/** Changes applied after inherited rows are merged. */
export interface BundlePatch {
  /** Rows upserted by id; a replacement wins whole-row. */
  entries?: readonly BundleEntry[];
  /** Row ids disabled in place. */
  disable?: readonly string[];
  /** Row ids removed entirely. */
  remove?: readonly string[];
}

/** One reusable composition layer. */
export interface BundlePreset {
  /** Stable preset identity. */
  id: string;
  /** Display name. */
  name: string;
  /** One-line description. */
  description: string;
  /** Parent preset id, or an ordered list applied left to right. */
  extends?: string | readonly string[];
  /** Rows inserted after all inherited rows. */
  entries?: readonly BundleEntry[];
  /** Patch applied after inheritance and insertion. */
  patch?: BundlePatch;
}

/** A fully merged bundle. */
export interface ResolvedBundle {
  /** Requested preset identity. */
  id: string;
  name: string;
  description: string;
  /** Inheritance chain, root first, ending with {@link id}. */
  lineage: string[];
  /** Every row, including disabled rows, in merge order. */
  entries: BundleEntry[];
  /** Rows whose `enabled` is not `false`. */
  active: BundleEntry[];
  /** Non-fatal diagnostics collected while resolving. */
  warnings: string[];
}

/** Construction options for {@link BundleRegistry}. */
export interface BundleRegistryOptions {
  /** Additional presets registered after the built-in catalog. */
  presets?: Iterable<BundlePreset>;
}
