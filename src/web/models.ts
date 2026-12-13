import { PROVIDERS, type Config } from "../config.js";
import type { ProviderName } from "../types.js";

export interface ModelOption {
  provider: ProviderName;
  model: string;
  label: string;
  group: string;
}

const GROUP_NAMES: Record<ProviderName, string> = {
  ollama: "Local · Ollama",
  openai: "OpenAI-compatible",
  sandbase: "Sandbase (DeepSeek)",
  anthropic: "Anthropic",
};

export async function getModelOptions(config: Config): Promise<ModelOption[]> {
  const options: ModelOption[] = [];
  const seen = new Set<string>();
  const add = (provider: ProviderName, model: string, label?: string): void => {
    const clean = model.trim();
    if (!clean) return;
    const key = `${provider}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    options.push({
      provider,
      model: clean,
      label: label ?? clean,
      group: GROUP_NAMES[provider],
    });
  };

  for (const provider of PROVIDERS) {
    const profile = config.providers[provider];
    for (const model of profile.models ?? [profile.model]) add(provider, model);
    add(provider, profile.model);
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
