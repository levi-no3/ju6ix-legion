import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProviderName } from "./types.js";

export interface ProviderProfile {
  baseUrl: string;
  apiKey: string;
  model: string;
  models: string[];
  contextWindow: number;
}

export function maxOutputTokensForModel(model: string): number {
  const value = model.toLowerCase();
  if (value === "gpt2") return 256;
  if (/(?:^|[/_-])o[134](?:$|[-_.])/.test(value) || /o[134]-/.test(value)) return 65_536;
  if (/gpt-4\.1|gpt-4o|gpt-4-turbo|gpt-4-1106|gpt-4-0125/.test(value)) return 16_384;
  if (/claude-(?:3-5|3-7|sonnet-4|opus-4)/.test(value)) return 16_384;
  if (/claude-3/.test(value)) return 8_192;
  if (/deepseek|qwen|llama|mistral|mixtral/.test(value)) return 8_192;
  return 8_192;
}

export function clampMaxTokens(value: number, model: string): number {
  return Math.max(256, Math.min(Math.trunc(value), maxOutputTokensForModel(model)));
}

export const MAX_MODELS_PER_PROVIDER = 64;
export const MAX_ALLOWED_ROOTS = 32;

export function normalizeApprovalPolicy(input: unknown): ApprovalPolicy | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const mode = value.mode === "yolo" ? "yolo" : value.mode === "ask" ? "ask" : null;
  if (!mode) return null;
  const allow = Array.isArray(value.allow)
    ? [...new Set(value.allow.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean))]
        .slice(0, MAX_APPROVAL_GRANTS)
    : [];
  return { mode, allow, allowDestructive: value.allowDestructive === true };
}

export function normalizeRootList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const roots: string[] = [];
  for (const value of input) {
    if (typeof value !== "string") continue;
    const root = value.trim();
    if (!root || roots.includes(root)) continue;
    roots.push(root);
  }
  return roots.slice(0, MAX_ALLOWED_ROOTS);
}

export function normalizeModelList(input: unknown, fallback = ""): string[] {
  const values = Array.isArray(input) ? input : [];
  const models: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const model = value.trim();
    if (!model || model.length > 200 || models.includes(model)) return;
    models.push(model);
  };
  add(fallback);
  for (const value of values) add(value);
  return models.slice(0, MAX_MODELS_PER_PROVIDER);
}

export type EffortLevel = "low" | "medium" | "high" | "max";
export const EFFORT_LEVELS: EffortLevel[] = ["low", "medium", "high", "max"];

export type ApprovalMode = "ask" | "yolo";

export interface ApprovalPolicy {
  mode: ApprovalMode;
  allow: string[];
  allowDestructive: boolean;
}

export const MAX_APPROVAL_GRANTS = 200;

export function isEffortLevel(value: unknown): value is EffortLevel {
  return value === "low" || value === "medium" || value === "high" || value === "max";
}

export function maxStepsForEffort(effort: EffortLevel | undefined, configuredMax: number): number {
  const targets: Record<EffortLevel, number> = {
    low: 10,
    medium: 20,
    high: 40,
    max: 80,
  };
  if (!effort) return configuredMax;
  const target = targets[effort];
  return Math.max(1, effort === "max" ? Math.max(target, configuredMax) : Math.min(target, configuredMax));
}

export interface Config {
  provider: ProviderName;
  providers: Record<ProviderName, ProviderProfile>;
  temperature: number;
  maxTokens: number;
  maxSteps: number;
  maxSubagents: number;
  subagentMaxSteps: number;
  effort: EffortLevel;
  approval: ApprovalPolicy;
  allowOutsideRoots: string[];
  allowEntirePc: boolean;
  allowLocalFetch: boolean;
}

export interface Settings {
  provider: ProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
  contextWindow: number;
  temperature: number;
  maxTokens: number;
  maxSteps: number;
  maxSubagents: number;
  subagentMaxSteps: number;
  effort: EffortLevel;
  approval: ApprovalPolicy;
  allowOutsideRoots: string[];
  allowEntirePc: boolean;
  allowLocalFetch: boolean;
}

export const PROVIDERS: ProviderName[] = ["ollama", "gpt2", "openai", "openrouter", "sandbase", "anthropic"];

const OPENROUTER_FREE_MODELS = [
  "openrouter/free",
  "nvidia/nemotron-3.5-lightning:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "meta/muse-ember-1.1:free",
  "recursive/flint-v1.1:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "liquid/lfm-3-1.7b:free",
];

const DEFAULT_PROFILES: Record<ProviderName, ProviderProfile> = {
  ollama: {
    baseUrl: "http://127.0.0.1:11434",
    apiKey: "",
    model: "qwen2.5:3b",
    models: ["qwen2.5:3b"],
    contextWindow: 8192,
  },
  gpt2: {
    baseUrl: "",
    apiKey: "",
    model: "gpt2",
    models: ["gpt2"],
    // GPT-2's hard limit is 1024 tokens; the profile window is 2048 so the
    // shared context budget (window - maxTokens >= 1024) stays valid. The
    // worker truncates prompts to the model's real 1024-token limit.
    contextWindow: 2048,
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o-mini",
    models: ["gpt-4o-mini"],
    contextWindow: 128000,
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "",
    model: "openrouter/free",
    models: OPENROUTER_FREE_MODELS,
    contextWindow: 200000,
  },
  sandbase: {
    baseUrl: "https://api.sandbase.ai/v1",
    apiKey: "",
    model: "deepseek/deepseek-v4.1-flash:free",
    models: ["deepseek/deepseek-v4.1-flash:free", "deepseek/deepseek-v4.1-flash"],
    contextWindow: 380928,
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    apiKey: "",
    model: "claude-sonnet-4-5",
    models: ["claude-sonnet-4-5"],
    contextWindow: 200000,
  },
};

export function isProviderName(value: unknown): value is ProviderName {
  return (
    value === "ollama" ||
    value === "gpt2" ||
    value === "openai" ||
    value === "openrouter" ||
    value === "sandbase" ||
    value === "anthropic"
  );
}

export function harnessHome(): string {
  const custom = process.env.JU6IX_HOME?.trim() || process.env.HARNESS_HOME?.trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), ".ju6ix-legion");
}

export function configFile(): string {
  return path.join(harnessHome(), "config.json");
}

export function workspaceFile(): string {
  return path.join(harnessHome(), "workspace.txt");
}

export function sessionsDir(): string {
  return path.join(harnessHome(), "sessions");
}

function defaultConfig(): Config {
  return {
    provider: "ollama",
    providers: structuredClone(DEFAULT_PROFILES),
    temperature: 0.2,
    maxTokens: 2048,
    maxSteps: 40,
    maxSubagents: 8,
    subagentMaxSteps: 24,
    effort: "medium",
    approval: { mode: "ask", allow: [], allowDestructive: false },
    allowOutsideRoots: [],
    allowEntirePc: false,
    allowLocalFetch: false,
  };
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function mergeConfig(raw: unknown): { config: Config; warnings: string[] } {
  const config = defaultConfig();
  const warnings: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { config, warnings };

  const input = raw as Record<string, unknown>;
  if (isProviderName(input.provider)) config.provider = input.provider;

  const providers = input.providers;
  if (providers && typeof providers === "object" && !Array.isArray(providers)) {
    for (const name of PROVIDERS) {
      const value = (providers as Record<string, unknown>)[name];
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const profile = value as Record<string, unknown>;
      const fallback = config.providers[name];
      const baseUrl = asString(profile.baseUrl, fallback.baseUrl).trim() || fallback.baseUrl;
      const rawModel = asString(profile.model, "").trim();
      const models = normalizeModelList(
        profile.models,
        rawModel || (Array.isArray(profile.models) && profile.models.length > 0 ? "" : fallback.model),
      );
      const model = rawModel && models.includes(rawModel) ? rawModel : models[0] || fallback.model;
      config.providers[name] = {
        baseUrl,
        model,
        models: models.length > 0 ? models : [model],
        apiKey: asString(profile.apiKey, fallback.apiKey),
        contextWindow: asNumber(profile.contextWindow, fallback.contextWindow, 2048, 2_000_000),
      };
    }
  }

  config.temperature = asNumber(input.temperature, config.temperature, 0, 2);
  config.maxTokens = clampMaxTokens(
    asNumber(input.maxTokens, config.maxTokens, 256, 128_000),
    config.providers[config.provider].model,
  );
  config.maxSteps = asNumber(input.maxSteps, config.maxSteps, 1, 200);
  config.maxSubagents = asNumber(input.maxSubagents, config.maxSubagents, 1, 32);
  config.subagentMaxSteps = asNumber(input.subagentMaxSteps, config.subagentMaxSteps, 1, 100);
  if (isEffortLevel(input.effort)) config.effort = input.effort;
  const approval = normalizeApprovalPolicy(input.approval);
  if (approval) {
    config.approval = approval;
  } else if (input.autoApprove === true) {
    config.approval = { mode: "yolo", allow: [], allowDestructive: false };
    warnings.push("Legacy autoApprove=true was migrated to approval.mode=\"yolo\".");
  } else if (input.autoApprove === false) {
    config.approval = { mode: "ask", allow: [], allowDestructive: false };
  }
  config.allowOutsideRoots = normalizeRootList(input.allowOutsideRoots);
  config.allowEntirePc = input.allowEntirePc === true;
  config.allowLocalFetch = input.allowLocalFetch === true;
  return { config, warnings };
}

function ollamaBaseFromEnv(): string {
  const raw = process.env.OLLAMA_HOST?.trim();
  if (!raw) return DEFAULT_PROFILES.ollama.baseUrl;
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withProtocol.replace(/\/+$/, "");
}

async function detectOllama(): Promise<{ baseUrl: string; model: string } | null> {
  const baseUrl = ollamaBaseFromEnv();
  try {
    const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    const data = (await response.json()) as { models?: Array<{ name?: unknown }> };
    const names = (data.models ?? [])
      .map((entry) => (typeof entry?.name === "string" ? entry.name : ""))
      .filter(Boolean);
    if (names.length === 0) return { baseUrl, model: DEFAULT_PROFILES.ollama.model };

    const preferred = ["qwen2.5:3b", "llama3.2:3b", "qwen2.5:7b", "qwen2.5:1.5b", "llama3.2", "qwen3"];
    for (const candidate of preferred) {
      const match = names.find((name) => name === candidate || name.startsWith(`${candidate}:`));
      if (match) return { baseUrl, model: match };
    }
    return { baseUrl, model: names[0] };
  } catch {
    return null;
  }
}

export async function loadConfig(): Promise<{
  config: Config;
  created: boolean;
  detectedModel?: string;
  warnings: string[];
}> {
  const file = configFile();
  try {
    const text = await fs.readFile(file, "utf8");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid JSON in ${file}: ${message}`);
    }
    const merged = mergeConfig(raw);
    return { config: merged.config, created: false, warnings: merged.warnings };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;

    const config = defaultConfig();
    const detected = await detectOllama();
    if (detected) {
      config.provider = "ollama";
      config.providers.ollama.baseUrl = detected.baseUrl;
      config.providers.ollama.model = detected.model;
      config.providers.ollama.models = normalizeModelList(config.providers.ollama.models, detected.model);
    } else {
      config.provider = "openai";
    }
    await saveConfig(config);
    return { config, created: true, detectedModel: detected?.model, warnings: [] };
  }
}

export async function saveConfig(config: Config): Promise<void> {
  await fs.mkdir(harnessHome(), { recursive: true });
  await fs.writeFile(configFile(), `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function localHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0" || host.endsWith(".local");
}

export function isLocalUrl(url: string): boolean {
  try {
    return localHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function resolveApiKey(provider: ProviderName, profile: ProviderProfile): string {
  let apiKey = profile.apiKey;
  if (!apiKey && provider !== "ollama" && provider !== "gpt2") apiKey = process.env.HARNESS_API_KEY?.trim() ?? "";
  if (!apiKey && provider === "openai") {
    apiKey = process.env.DSH_API_KEY?.trim() ?? process.env.OPENAI_API_KEY?.trim() ?? "";
  }
  if (!apiKey && provider === "openrouter") apiKey = process.env.OPENROUTER_API_KEY?.trim() ?? "";
  if (!apiKey && provider === "anthropic") apiKey = process.env.ANTHROPIC_API_KEY?.trim() ?? "";
  return apiKey;
}

export function settingsFromConfig(config: Config): Settings {
  let provider = config.provider;
  const envProvider = process.env.HARNESS_PROVIDER?.trim().toLowerCase();
  if (isProviderName(envProvider)) provider = envProvider;

  const profile = config.providers[provider];
  let baseUrl = profile.baseUrl;
  let model = profile.model;

  const envBaseUrl = process.env.HARNESS_BASE_URL?.trim();
  const envModel = process.env.HARNESS_MODEL?.trim();
  if (envBaseUrl) baseUrl = envBaseUrl;
  if (envModel) model = envModel;
  const apiKey = resolveApiKey(provider, profile);

  return {
    provider,
    baseUrl,
    model,
    apiKey,
    contextWindow: profile.contextWindow,
    temperature: config.temperature,
    maxTokens: clampMaxTokens(config.maxTokens, model),
    maxSteps: config.maxSteps,
    maxSubagents: config.maxSubagents,
    subagentMaxSteps: config.subagentMaxSteps,
    effort: config.effort,
    approval: {
      mode: config.approval.mode,
      allow: [...config.approval.allow],
      allowDestructive: config.approval.allowDestructive,
    },
    allowOutsideRoots: [...config.allowOutsideRoots],
    allowEntirePc: config.allowEntirePc,
    allowLocalFetch: config.allowLocalFetch,
  };
}

export function settingsForProvider(
  base: Settings,
  config: Config,
  provider: ProviderName,
  modelOverride?: string,
): Settings {
  const profile = config.providers[provider];
  const model = modelOverride?.trim() || profile.model;
  return {
    ...base,
    provider,
    baseUrl: profile.baseUrl,
    model,
    maxTokens: clampMaxTokens(base.maxTokens, model),
    apiKey: resolveApiKey(provider, profile),
    contextWindow: profile.contextWindow,
  };
}

export function credentialWarning(settings: Settings): string | null {
  if (settings.provider === "anthropic" && !settings.apiKey) {
    return `No Anthropic API key configured. Set ANTHROPIC_API_KEY or providers.anthropic.apiKey in ${configFile()}.`;
  }
  if (settings.provider === "openai" && !settings.apiKey && !isLocalUrl(settings.baseUrl)) {
    return `No API key configured for ${settings.baseUrl}. Set OPENAI_API_KEY or providers.openai.apiKey in ${configFile()}.`;
  }
  if (settings.provider === "openrouter" && !settings.apiKey && !isLocalUrl(settings.baseUrl)) {
    return `No OpenRouter API key configured. Set OPENROUTER_API_KEY or providers.openrouter.apiKey in ${configFile()}.`;
  }
  return null;
}

export function maskKey(key: string): string {
  if (!key) return "(not set)";
  if (key.length <= 8) return "******";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}
