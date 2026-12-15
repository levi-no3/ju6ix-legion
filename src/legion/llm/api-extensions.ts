import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { deepFreeze } from "../kernel/values.js";

export type LlmApiJson =
  | null
  | boolean
  | number
  | string
  | LlmApiJson[]
  | { [key: string]: LlmApiJson };

export interface LlmApiHeaderRequest {
  sessionId?: string;
  purpose?: string;
}

export interface LlmApiExtensionRequest extends LlmApiHeaderRequest {
  body: Readonly<Record<string, LlmApiJson>>;
  signal: AbortSignal;
}

export interface PreparedLlmApiExtension<T extends LlmApiJson> {
  value: T;
  accept?(): void | Promise<void>;
}

export interface LlmApiExtensionProvider<T extends LlmApiJson> {
  prepare(
    request: LlmApiExtensionRequest,
  ): PreparedLlmApiExtension<T> | undefined | Promise<PreparedLlmApiExtension<T> | undefined>;
}

export interface LlmApiHeaderProvider<T extends string> {
  value(request: LlmApiHeaderRequest): T | undefined;
}

export interface PreparedLlmApiExtensions {
  fields: Readonly<Record<string, LlmApiJson>>;
  accept(): Promise<void>;
}

const HEADER_NAME = /^x-ju6ix-legion-[0-9a-z]+(?:-[0-9a-z]+)*$/u;
const HEADER_VALUE = /^[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?$/u;
const RESERVED_HEADERS = new Set([
  "x-ju6ix-legion-user-id",
  "x-ju6ix-legion-session-id",
  "x-ju6ix-legion-compact",
]);

export class LlmApiExtensionRegistry extends Service {
  static provide = "llmApiExtensions";

  private readonly fields = new Map<string, LlmApiExtensionProvider<LlmApiJson>>();
  private readonly headerProviders = new Map<string, LlmApiHeaderProvider<string>>();

  constructor(ctx: Context) {
    super(ctx);
  }

  register(field: string, provider: LlmApiExtensionProvider<LlmApiJson>): () => void {
    const name = field.trim();
    if (!name || name !== field) {
      throw new Error("LLM API extension fields must be non-blank trimmed strings");
    }
    if (this.fields.has(name)) {
      throw new Error(`LLM API extension field "${name}" is already registered`);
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

  registerHeader(name: string, provider: LlmApiHeaderProvider<string>): () => void {
    if (!HEADER_NAME.test(name)) {
      throw new Error("LLM API extension headers must be lowercase x-ju6ix-legion-* names");
    }
    if (RESERVED_HEADERS.has(name)) {
      throw new Error(`LLM API extension header "${name}" is reserved`);
    }
    if (this.headerProviders.has(name)) {
      throw new Error(`LLM API extension header "${name}" is already registered`);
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

  async prepare(request: LlmApiExtensionRequest): Promise<PreparedLlmApiExtensions> {
    request.signal.throwIfAborted();
    const fields: Record<string, LlmApiJson> = Object.create(null) as Record<string, LlmApiJson>;
    const acceptors: Array<() => void | Promise<void>> = [];
    for (const [name, provider] of this.fields) {
      let prepared: PreparedLlmApiExtension<LlmApiJson> | undefined;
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

  headers(request: LlmApiHeaderRequest): Readonly<Record<string, string>> {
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
