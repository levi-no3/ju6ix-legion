import { PROVIDERS, resolveApiKey, type Config } from "../config.js";
import { getModelImageSupport } from "../providers/capabilities.js";
import type { ProviderName } from "../types.js";

export interface ModelOption {
  provider: ProviderName;
  model: string;
  label: string;
  group: string;
  supportsImages?: boolean;
}

const GROUP_NAMES: Record<ProviderName, string> = {
  ollama: "Local · Ollama",
  gpt2: "Local · GPT-2",
  openai: "OpenAI-compatible",
  openrouter: "OpenRouter · Free",
  sandbase: "Sandbase (DeepSeek)",
  anthropic: "Anthropic",
};

export async function getModelOptions(config: Config): Promise<ModelOption[]> {
  const imageSupport = new Map<ProviderName, Map<string, boolean>>();
  await Promise.all(
    (["openai", "openrouter", "sandbase"] as const).map(async (provider) => {
      const profile = config.providers[provider];
      const apiKey = resolveApiKey(provider, profile);
      if (!apiKey) return;
      const models = await getModelImageSupport(profile.baseUrl, apiKey);
      if (models) imageSupport.set(provider, models);
    }),
  );

  const options: ModelOption[] = [];
  const seen = new Set<string>();
  const add = (provider: ProviderName, model: string, label?: string): void => {
    const clean = model.trim();
    if (!clean) return;
    const key = `${provider}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    const supportsImages = imageSupport.get(provider)?.get(clean);
    options.push({
      provider,
      model: clean,
      label: label ?? clean,
      group: GROUP_NAMES[provider],
      ...(supportsImages === undefined ? {} : { supportsImages }),
    });
  };

  for (const provider of PROVIDERS) {
    const profile = config.providers[provider];
    for (const model of profile.models ?? [profile.model]) add(provider, model);
    add(provider, profile.model);
  }

  // GPT-2 is text-only; surface that in the picker like other text-only models.
  for (const option of options) {
    if (option.provider === "gpt2") option.supportsImages = false;
  }

  try {
    const response = await fetch(`${config.providers.ollama.baseUrl.replace(/\/+$/, "")}/api/tags`, {
      signal: AbortSignal.timeout(1500),
    });
    if (response.ok) {
      const data = (await response.json()) as { models?: Array<{ name?: unknown }> };
      for (const entry of data.models ?? []) {
        if (typeof entry?.name === "string" && entry.name) add("ollama", entry.name);
      }
    }
  } catch {
    // Ollama may not be running; configured models still appear.
  }

  const groupOrder = new Map(PROVIDERS.map((provider, index) => [GROUP_NAMES[provider], index]));
  options.sort((a, b) => {
    const group = (groupOrder.get(a.group) ?? 99) - (groupOrder.get(b.group) ?? 99);
    return group !== 0 ? group : a.model.localeCompare(b.model);
  });
  return options;
}
