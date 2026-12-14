import { versionedAiUrl } from "./http.js";

const CACHE_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 30_000;

interface CapabilityCacheEntry {
  expiresAt: number;
  models: Map<string, boolean> | null;
  pending?: Promise<Map<string, boolean> | null>;
}

const cache = new Map<string, CapabilityCacheEntry>();

function cacheKey(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "").toLowerCase();
}

function imageSupportFromRecord(record: Record<string, unknown>): boolean | undefined {
  const modalities = (value: unknown): string[] | null =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;

  const direct = modalities(record.input_modalities);
  if (direct) return direct.includes("image");

  const architecture = record.architecture;
  if (architecture && typeof architecture === "object") {
    const nested = modalities((architecture as Record<string, unknown>).input_modalities);
    if (nested) return nested.includes("image");
  }

  const capabilities = record.capabilities;
  const vision =
    typeof record.supports_vision === "boolean"
      ? record.supports_vision
      : capabilities && typeof capabilities === "object" && typeof (capabilities as Record<string, unknown>).vision === "boolean"
        ? ((capabilities as Record<string, unknown>).vision as boolean)
        : undefined;
  if (vision !== undefined) return vision;

  const legacy = modalities(record.modalities);
  if (legacy) return legacy.includes("image");
  return undefined;
}

/** Parse an OpenAI-compatible /models payload into model id -> image support. */
export function parseModelImageSupport(payload: unknown): Map<string, boolean> {
  const models = new Map<string, boolean>();
  const data = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const entries = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id =
      typeof record.id === "string"
        ? record.id
        : typeof record.name === "string"
          ? record.name
          : "";
    if (!id) continue;
    const support = imageSupportFromRecord(record);
    if (support !== undefined) models.set(id, support);
  }
  return models;
}

async function fetchModelCapabilities(
  baseUrl: string,
  apiKey: string,
): Promise<Map<string, boolean> | null> {
  try {
    const response = await fetch(versionedAiUrl(baseUrl, "/models"), {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    return parseModelImageSupport(await response.json());
  } catch {
    return null;
  }
}

export async function getModelImageSupport(
  baseUrl: string,
  apiKey: string,
): Promise<Map<string, boolean> | null> {
  const key = cacheKey(baseUrl);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached) {
    if (cached.pending) return cached.pending;
    if (cached.expiresAt > now) return cached.models;
  }

  const entry: CapabilityCacheEntry = { expiresAt: now + CACHE_TTL_MS, models: null };
  entry.pending = fetchModelCapabilities(baseUrl, apiKey).then((models) => {
    entry.models = models;
    entry.pending = undefined;
    entry.expiresAt = Date.now() + (models ? CACHE_TTL_MS : FAILURE_TTL_MS);
    return models;
  });
  cache.set(key, entry);
  return entry.pending;
}

export async function modelSupportsImages(
  baseUrl: string,
  apiKey: string,
  model: string,
): Promise<boolean | undefined> {
  const models = await getModelImageSupport(baseUrl, apiKey);
  return models?.get(model);
}

/** Record a capability learned from a provider rejection so later turns avoid it. */
export function rememberModelImageSupport(baseUrl: string, model: string, supportsImages: boolean): void {
  const key = cacheKey(baseUrl);
  let entry = cache.get(key);
  if (entry?.pending) return;
  if (!entry) {
    entry = { expiresAt: 0, models: new Map() };
    cache.set(key, entry);
  }
  const models = entry.models ?? new Map<string, boolean>();
  entry.models = models;
  models.set(model, supportsImages);
  entry.expiresAt = Date.now() + CACHE_TTL_MS;
}

export function isImageContentError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /content must be a string|image_url|image input|vision|multimodal/i.test(message);
}
