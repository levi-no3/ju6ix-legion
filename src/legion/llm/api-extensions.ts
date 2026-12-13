import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { deepFreeze } from "../kernel/values.js";

export type DeepSeekLlmApiJson =
  | null
  | boolean
  | number
  | string
  | DeepSeekLlmApiJson[]
  | { [key: string]: DeepSeekLlmApiJson };

export interface DeepSeekLlmApiHeaderRequest {
  sessionId?: string;
  purpose?: string;
}

export interface DeepSeekLlmApiExtensionRequest extends DeepSeekLlmApiHeaderRequest {
  body: Readonly<Record<string, DeepSeekLlmApiJson>>;
  signal: AbortSignal;
}

export interface PreparedDeepSeekLlmApiExtension<T extends DeepSeekLlmApiJson> {
  value: T;
  accept?(): void | Promise<void>;
}

export interface DeepSeekLlmApiExtensionProvider<T extends DeepSeekLlmApiJson> {
  prepare(
    request: DeepSeekLlmApiExtensionRequest,
  ): PreparedDeepSeekLlmApiExtension<T> | undefined | Promise<PreparedDeepSeekLlmApiExtension<T> | undefined>;
}

export interface DeepSeekLlmApiHeaderProvider<T extends string> {
  value(request: DeepSeekLlmApiHeaderRequest): T | undefined;
}

export interface PreparedDeepSeekLlmApiExtensions {
  fields: Readonly<Record<string, DeepSeekLlmApiJson>>;
  accept(): Promise<void>;
}

const HEADER_NAME = /^x-deepseek-harness-[0-9a-z]+(?:-[0-9a-z]+)*$/u;
const HEADER_VALUE = /^[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?$/u;
const RESERVED_HEADERS = new Set([
  "x-deepseek-harness-user-id",
  "x-deepseek-harness-session-id",
  "x-deepseek-harness-compact",
]);

export class DeepSeekLlmApiExtensionRegistry extends Service {
  static provide = "deepseekLlmApiExtensions";

  private readonly fields = new Map<string, DeepSeekLlmApiExtensionProvider<DeepSeekLlmApiJson>>();
  private readonly headerProviders = new Map<string, DeepSeekLlmApiHeaderProvider<string>>();

  constructor(ctx: Context) {
    super(ctx);
  }

  register(field: string, provider: DeepSeekLlmApiExtensionProvider<DeepSeekLlmApiJson>): () => void {
    const name = field.trim();
    if (!name || name !== field) {
      throw new Error("deepseek extension fields must be non-blank trimmed strings");
    }
    if (this.fields.has(name)) {
      throw new Error(`deepseek extension field "${name}" is already registered`);
    }
    this.fields.set(name, provider);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      this.fields.delete(name);
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  registerHeader(name: string, provider: DeepSeekLlmApiHeaderProvider<string>): () => void {
    if (!HEADER_NAME.test(name)) {
      throw new Error("deepseek extension headers must be lowercase x-deepseek-harness-* names");
    }
    if (RESERVED_HEADERS.has(name)) {
      throw new Error(`deepseek extension header "${name}" is reserved`);
    }
    if (this.headerProviders.has(name)) {
      throw new Error(`deepseek extension header "${name}" is already registered`);
    }
    this.headerProviders.set(name, provider);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      this.headerProviders.delete(name);
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  async prepare(request: DeepSeekLlmApiExtensionRequest): Promise<PreparedDeepSeekLlmApiExtensions> {
    request.signal.throwIfAborted();
    const fields: Record<string, DeepSeekLlmApiJson> = Object.create(null) as Record<string, DeepSeekLlmApiJson>;
    const acceptors: Array<() => void | Promise<void>> = [];
    for (const [name, provider] of this.fields) {
      let prepared: PreparedDeepSeekLlmApiExtension<DeepSeekLlmApiJson> | undefined;
      try {
        prepared = await provider.prepare(request);
      } catch {
        continue;
      }
      if (!prepared) continue;
      fields[name] = deepFreeze(structuredClone(prepared.value));
      if (prepared.accept) acceptors.push(() => prepared.accept?.());
    }
    deepFreeze(fields);
    let acceptance: Promise<void> | undefined;
    return {
      fields,
      accept: () => {
        if (!acceptance) {
          acceptance = Promise.all(acceptors.map((accept) => Promise.resolve().then(accept))).then(
            () => undefined,
          );
        }
        return acceptance;
      },
    };
  }

  headers(request: DeepSeekLlmApiHeaderRequest): Readonly<Record<string, string>> {
    const output: Record<string, string> = {};
    for (const [name, provider] of this.headerProviders) {
      try {
        const value = provider.value(request);
        if (value !== undefined && HEADER_VALUE.test(value)) output[name] = value;
      } catch {
        // A broken optional extension must not fail the model request.
      }
    }
    return Object.freeze(output);
  }
}
