import type { Settings } from "../config.js";
import type { Provider } from "../types.js";
import { AnthropicProvider } from "./anthropic.js";
import { Gpt2Provider } from "./gpt2.js";
import { OllamaProvider } from "./ollama.js";
import { OpenAIProvider } from "./openai.js";

export function createProvider(settings: Settings): Provider {
  const options = { baseUrl: settings.baseUrl, apiKey: settings.apiKey };
  switch (settings.provider) {
    case "ollama":
      return new OllamaProvider(options);
    case "gpt2":
      return new Gpt2Provider(options);
    case "anthropic":
      return new AnthropicProvider(options);
    case "openai":
    case "openrouter":
    case "sandbase":
      return new OpenAIProvider(options);
  }
}
