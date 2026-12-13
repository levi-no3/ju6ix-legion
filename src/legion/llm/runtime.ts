import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { deepFreeze } from "../kernel/values.js";
import { LlmError } from "./errors.js";
import {
  resolveRetryPolicy,
  type ResolvedRetryPolicy,
  type RetryPolicyConfig,
} from "./retry.js";
import type {
  GenerateOptions,
  LlmCallConfig,
  LlmConfigurableProvider,
  LlmDiscoveredModel,
  LlmImageRequestPricing,
  LlmModelContext,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  StreamChunk,
} from "./types.js";

export interface AdapterRegistrationHandle {
  readonly providers: readonly string[];
  dispose(): void;
}

export interface DirectoryRegistrationHandle {
  readonly providers: readonly string[];
  dispose(): void;
}

export interface DiscoveryRegistrationHandle {
  readonly settingsNs: string;
  dispose(): void;
}

export interface PreparedLlmCall {
  readonly config: LlmCallConfig;
  readonly retryPolicy: ResolvedRetryPolicy;
  readonly context: LlmModelContext;
  stream(options?: Partial<GenerateOptions>): AsyncIterable<StreamChunk>;
}

export interface RegisterAdapterOptions {
  retryPolicy?: RetryPolicyConfig;
}

export abstract class LlmAdapter {
  providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: provider };
  }

  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>;

  async listModels(_provider: string, _signal?: AbortSignal): Promise<LlmModelInfo[]> {
    return [];
  }

  async resolveModelInfo(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const listed = await this.listModels(provider, signal);
    const found = listed.find((entry) => entry.id === model);
    return {
      id: model,
      provider,
      name: found?.name,
      contextWindow: found?.contextWindow ?? 128_000,
      maxOutputTokens: found?.maxOutputTokens ?? 8_192,
      inputModalities: found?.inputModalities ?? ["text"],
    };
  }

  imageRequestPricing(_provider: string, _model: string): LlmImageRequestPricing | undefined {
    return undefined;
  }

  fileRequestText(ref: unknown): string {
    if (ref && typeof ref === "object" && "path" in ref) return String((ref as { path: unknown }).path);
    return String(ref);
  }
}

interface AdapterRecord {
  adapter: LlmAdapter;
  retryPolicy: ResolvedRetryPolicy;
}

export class LlmRuntime extends Service {
  static provide = "llm";

  private readonly adapters = new Map<string, AdapterRecord>();
  private readonly configurable = new Map<string, LlmConfigurableProvider>();
  private readonly discoveries = new Map<
    string,
    (provider: string | undefined, signal?: AbortSignal) => Promise<LlmDiscoveredModel[]>
  >();

  constructor(ctx: Context) {
    super(ctx);
  }

  listProviders(): LlmProviderInfo[] {
    return [...this.adapters.entries()].map(([provider, record]) =>
      record.adapter.providerInfo(provider),
    );
  }

  listConfigurableProviders(): LlmConfigurableProvider[] {
    return [...this.configurable.values()].map((entry) => ({ ...entry }));
  }

  registerAdapter(
    providers: string | readonly string[],
    adapter: LlmAdapter,
    options: RegisterAdapterOptions = {},
  ): AdapterRegistrationHandle {
    const ids = [...new Set(Array.isArray(providers) ? providers : [providers])]
      .map((provider) => provider.trim())
      .filter(Boolean);
    if (ids.length === 0) throw new LlmError("At least one provider is required.", "INVALID_ADAPTER");
    for (const provider of ids) {
      if (this.adapters.has(provider)) {
        throw new LlmError(`Provider "${provider}" already has an adapter.`, "DUPLICATE_ADAPTER");
      }
    }
    const retryPolicy = resolveRetryPolicy(options.retryPolicy);
    let disposed = false;
    const record: AdapterRecord = { adapter, retryPolicy };
    for (const provider of ids) this.adapters.set(provider, record);
    this.ctx.emit("llm/adapters-updated");
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      for (const provider of ids) {
        if (this.adapters.get(provider) === record) this.adapters.delete(provider);
      }
      this.ctx.emit("llm/adapters-updated");
    };
    this.ctx.effect(() => dispose);
    return { providers: ids, dispose };
  }

  registerConfigurableProviders(entries: readonly LlmConfigurableProvider[]): DirectoryRegistrationHandle {
    const added: string[] = [];
    for (const entry of entries) {
      if (this.configurable.has(entry.provider)) {
        throw new LlmError(
          `Provider "${entry.provider}" is already configurable.`,
          "DUPLICATE_DIRECTORY",
        );
      }
      added.push(entry.provider);
    }
    for (const entry of entries) this.configurable.set(entry.provider, { ...entry });
    this.ctx.emit("llm/adapters-updated");
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      for (const provider of added) this.configurable.delete(provider);
      this.ctx.emit("llm/adapters-updated");
    };
    this.ctx.effect(() => dispose);
    return { providers: added, dispose };
  }

  registerModelDiscovery(
    settingsNs: string,
    discover: (provider: string | undefined, signal?: AbortSignal) => Promise<LlmDiscoveredModel[]>,
  ): DiscoveryRegistrationHandle {
    if (this.discoveries.has(settingsNs)) {
      throw new LlmError(
        `Discovery namespace "${settingsNs}" is already registered.`,
        "DUPLICATE_DISCOVERY",
      );
    }
    this.discoveries.set(settingsNs, discover);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      this.discoveries.delete(settingsNs);
    };
    this.ctx.effect(() => dispose);
    return { settingsNs, dispose };
  }

  async discoverModels(settingsNs?: string, signal?: AbortSignal): Promise<LlmDiscoveredModel[]> {
    const namespaces = settingsNs ? [settingsNs] : [...this.discoveries.keys()];
    if (namespaces.length === 0) return [];
    const output: LlmDiscoveredModel[] = [];
    for (const namespace of namespaces) {
      const discover = this.discoveries.get(namespace);
      if (!discover) throw new LlmError(`No discovery for "${namespace}".`, "NO_DISCOVERY");
      const models = await discover(settingsNs, signal);
      if (!Array.isArray(models)) throw new LlmError("Discovery returned an invalid catalog.", "INVALID_DISCOVERY");
      output.push(...models);
    }
    return output;
  }

  async listModels(provider: string, signal?: AbortSignal): Promise<LlmModelInfo[]> {
    const record = this.adapters.get(provider);
    if (!record) throw new LlmError(`No adapter for provider "${provider}".`, "NO_ADAPTER");
    return record.adapter.listModels(provider, signal);
  }

  async resolveModelInfo(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const record = this.adapters.get(provider);
    if (!record) throw new LlmError(`No adapter for provider "${provider}".`, "NO_ADAPTER");
    const info = await record.adapter.resolveModelInfo(provider, model, signal);
    if (info.id !== model || info.provider !== provider) {
      throw new LlmError("Adapter returned mismatched model information.", "INVALID_MODEL_INFO");
    }
    if (!Number.isFinite(info.contextWindow) || info.contextWindow <= 0) {
      throw new LlmError("Adapter returned an invalid context window.", "INVALID_MODEL_CONTEXT");
    }
    if (!Number.isFinite(info.maxOutputTokens) || info.maxOutputTokens <= 0) {
      throw new LlmError("Adapter returned an invalid output limit.", "INVALID_MODEL_MAX_TOKENS");
    }
    return info;
  }

  async resolveCallConfig(config: LlmCallConfig, signal?: AbortSignal): Promise<LlmCallConfig> {
    const info = await this.resolveModelInfo(config.provider, config.model, signal);
    const maxTokens = Math.max(1, Math.min(config.maxTokens ?? info.maxOutputTokens, info.maxOutputTokens));
    return { ...config, maxTokens };
  }

  async prepareCall(config: LlmCallConfig, signal?: AbortSignal): Promise<PreparedLlmCall> {
    const record = this.adapters.get(config.provider);
    if (!record) throw new LlmError(`No adapter for provider "${config.provider}".`, "NO_ADAPTER");
    const resolved = await this.resolveCallConfig(config, signal);
    const info = await this.resolveModelInfo(resolved.provider, resolved.model, signal);
    const frozen = deepFreeze({ ...resolved });
    let consumed = false;
    return {
      config: frozen,
      retryPolicy: record.retryPolicy,
      context: {
        provider: info.provider,
        model: info.id,
        contextWindow: info.contextWindow,
        maxOutputTokens: info.maxOutputTokens,
      },
      stream: (override: Partial<GenerateOptions> = {}): AsyncIterable<StreamChunk> => {
        if (consumed) throw new LlmError("A prepared call can only be streamed once.", "INVALID_PREPARED_CALL");
        consumed = true;
        return this.stream({ ...frozen, ...override, signal: override.signal ?? signal });
      },
    };
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const record = this.adapters.get(options.provider);
    if (!record) throw new LlmError(`No adapter for provider "${options.provider}".`, "NO_ADAPTER");
    const next = (): AsyncIterable<StreamChunk> => record.adapter.stream(options);
    return this.ctx.waterfall("llm/stream", options, next) as AsyncIterable<StreamChunk>;
  }

  retryPolicy(provider: string): ResolvedRetryPolicy {
    const record = this.adapters.get(provider);
    if (!record) throw new LlmError(`No adapter for provider "${provider}".`, "NO_ADAPTER");
    return record.retryPolicy;
  }

  imageRequestPricing(provider: string, model: string): LlmImageRequestPricing | undefined {
    return this.adapters.get(provider)?.adapter.imageRequestPricing(provider, model);
  }

  fileRequestText(ref: unknown): string {
    for (const { adapter } of this.adapters.values()) {
      return adapter.fileRequestText(ref);
    }
    return String(ref);
  }
}
