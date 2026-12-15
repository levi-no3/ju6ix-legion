/**
 * The Cordis-style context: a plugin container, service registry, event bus and
 * effect lifecycle owner.
 *
 * Key semantics adapted from the Cordis plugin model. See
 * THIRD_PARTY_NOTICES.md for attribution.
 * - a context is a proxy that exposes registered services as properties;
 * - `ctx.plugin()` loads a plugin in a child scope (fiber) and disposes all of
 *   its registrations when the fiber is disposed;
 * - plugins wait in a pending queue until their required injected services are
 *   provided, then start automatically;
 * - events bubble from child contexts to ancestors;
 * - `ctx.effect()` and `ctx.provide()` registrations are torn down LIFO when
 *   the owning context is disposed.
 *
 * @module legion/kernel/context
 */

import { HarnessError, KERNEL_ERROR_CODES } from "./errors.js";
import { EventBus, type EventName } from "./events.js";
import { Fiber, FiberState } from "./fiber.js";
import { LoggerService, type Logger } from "./logger.js";
import { describePlugin, isServiceClass, normalizeInject, type Inject, type Plugin, type PluginMeta, type ServiceClass } from "./registry.js";
import type { Service } from "./service.js";

const CONTEXT_BRAND: unique symbol = Symbol.for("legion.context.brand") as never;
const ROOT_LABEL: unique symbol = Symbol("legion.service.rootScope");
const ISOLATED: unique symbol = Symbol("legion.context.isolated");
const FILTER: unique symbol = Symbol("legion.context.filter");
const INTERCEPT: unique symbol = Symbol("legion.context.intercept");
const ANCHOR: unique symbol = Symbol("legion.context.anchor");

export const symbols = {
  /** Symbol key of the root context. */
  root: Symbol.for("legion.context.root") as never,
  /** Symbol key of the context brand. */
  is: CONTEXT_BRAND,
  /** Symbol key of the per-context isolation map. */
  isolate: ISOLATED,
  /** Symbol key of the per-context listener filter. */
  filter: FILTER,
  /** Symbol key of the per-context intercept map. */
  intercept: INTERCEPT,
  /** Symbol key of the context's own effect anchor. */
  anchor: ANCHOR,
} as const;

interface ServiceRecord {
  value: unknown;
  label: symbol;
  owner: Fiber | undefined;
}

interface AccessorRecord {
  get?: (self: Context) => unknown;
  set?: (value: unknown) => void;
}

export interface ContextOptions {
  fiber?: Fiber;
  /** Extra own properties copied onto the new context. */
  meta?: Record<string | symbol, unknown>;
}

interface PendingPlugin {
  fiber: Fiber;
  meta: PluginMeta;
  config: unknown;
  child: Context;
  active: boolean;
}

export interface Disposable {
  dispose(): unknown;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return Boolean(value) && typeof (value as { then?: unknown }).then === "function";
}

function isDisposable(value: unknown): value is Disposable {
  return Boolean(value) && typeof (value as Disposable).dispose === "function";
}

export class Context {
  // Dynamic service access: `ctx.llm`, `ctx.tools`, ... resolve through the proxy.
  [key: string]: any;

  $id: number;
  $parent: Context | undefined;
  $root: Context;
  $self: Context;
  $disposed = false;
  $fiber: Fiber | undefined;
  $services = new Map<string, ServiceRecord>();
  $accessors = new Map<string, AccessorRecord>();
  $children = new Set<Context>();
  $cleanups: Array<() => unknown> = [];
  $scopeLabels: Map<string, symbol>;
  $isolated = new Set<string>();
  $intercepts = new Map<string, unknown>();
  $pending: PendingPlugin[] = [];
  $retrying = false;
  $events: EventBus;
  $loggerService: LoggerService;
  $disposal: Promise<void> | undefined;

  constructor(parent?: Context, options: ContextOptions = {}) {
    this.$parent = parent;
    this.$self = this;
    this.$root = parent ? parent.$root : this;
    this.$scopeLabels = new Map(parent ? parent.$scopeLabels : []);
    this.$events = parent ? parent.$events : new EventBus();
    this.$loggerService = parent ? parent.$loggerService : new LoggerService();
    this.$fiber = options.fiber;
    this.$id = nextContextId();

    if (parent) parent.$children.add(this);
    if (options.meta) Object.assign(this, options.meta);

    const proxy = new Proxy(this, {
      get: (target, property, receiver) => {
        if (property === CONTEXT_BRAND) return true;
        if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
        if (typeof property === "string") {
          const accessor = target.$accessors.get(property);
          if (accessor) return accessor.get?.(target.$self);
          return resolveService(target, property);
        }
        return undefined;
      },
      set: (target, property, value) => {
        if (typeof property === "string") {
          const accessor = target.$accessors.get(property);
          if (accessor?.set) {
            accessor.set(value);
            return true;
          }
        }
        return Reflect.set(target, property, value);
      },
      has: (target, property) => {
        if (Reflect.has(target, property)) return true;
        if (typeof property === "string") {
          if (target.$accessors.has(property)) return true;
          return resolveService(target, property) !== undefined;
        }
        return false;
      },
    });
    this.$self = proxy;
    if (this.$fiber) this.$fiber = this.$fiber;
    if (parent) {
      parent.$children.delete(this);
      parent.$children.add(proxy);
    }
    return proxy;
  }

  // -------------------------------------------------------------------------
  // Services
  // -------------------------------------------------------------------------

  /** Resolve a service by name without throwing when absent. */
  get<T = unknown>(name: string, _strict = true): T | undefined {
    return resolveService(this.$self, name) as T | undefined;
  }

  /** True when a service is currently available (own or inherited). */
  has(name: string): boolean {
    return resolveService(this.$self, name) !== undefined;
  }

  /**
   * Register a service implementation owned by the current fiber. The returned
   * disposer unregisters it (also happens automatically on context disposal).
   */
  provide<T>(name: string, value: T): () => void {
    const self = this.$self;
    if (self.$disposed) throw new HarnessError(KERNEL_ERROR_CODES.PLUGIN_DISPOSED, "Context is disposed");
    if (self.$services.has(name)) {
      throw new HarnessError(KERNEL_ERROR_CODES.DUPLICATE_SERVICE, `Service "${name}" is already provided`, {
        details: { name },
      });
    }
    const record: ServiceRecord = { value, label: labelFor(self, name), owner: self.$fiber };
    self.$services.set(name, record);
    let disposed = false;
    const disposer = (): void => {
      if (disposed) return;
      disposed = true;
      if (self.$services.get(name) === record) {
        self.$services.delete(name);
        notifyServiceChange(self);
      }
    };
    self.$cleanups.push(disposer);
    notifyServiceChange(self);
    return disposer;
  }

  /** Replace the value of a service that was already provided. */
  set<T>(name: string, value: T): void {
    const self = this.$self;
    const record = self.$services.get(name);
    if (!record) {
      throw new HarnessError(KERNEL_ERROR_CODES.SERVICE_NOT_FOUND, `Service "${name}" was not provided in this context`, {
        details: { name },
      });
    }
    record.value = value;
    notifyServiceChange(self);
  }

  /** Define a computed context property backed by get/set hooks. */
  accessor(name: string, options: Omit<AccessorRecord, "type">): void {
    const self = this.$self;
    if (self.$accessors.has(name)) {
      throw new HarnessError(KERNEL_ERROR_CODES.DUPLICATE_SERVICE, `Accessor "${name}" is already defined`);
    }
    self.$accessors.set(name, options);
    self.$cleanups.push(() => {
      self.$accessors.delete(name);
    });
  }

  /** Expose selected members of a service directly on the context. */
  mixin(name: string, keys: string[]): void {
    const self = this.$self;
    for (const key of keys) {
      self.accessor(key, {
        get: () => {
          const service = resolveService(self, name) as Record<string, unknown> | undefined;
          const member = service?.[key];
          return typeof member === "function" ? (member as (...a: unknown[]) => unknown).bind(service) : member;
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // Effects
  // -------------------------------------------------------------------------

  /**
   * Run `callback` immediately and register the returned disposer (a function
   * or an object with `dispose()`), which runs when this context is disposed.
   */
  effect(callback: () => unknown): void {
    const self = this.$self;
    if (self.$disposed) return;
    const result = callback();
    if (typeof result === "function") {
      self.$cleanups.push(result as () => unknown);
      return;
    }
    if (isDisposable(result)) {
      self.$cleanups.push(() => result.dispose());
      return;
    }
    if (isThenable(result)) {
      self.$cleanups.push(async () => {
        const resolved = await result;
        if (typeof resolved === "function") await (resolved as () => unknown)();
        else if (isDisposable(resolved)) await resolved.dispose();
      });
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  on(name: EventName, callback: (...args: unknown[]) => unknown, options?: boolean | { prepend?: boolean; global?: boolean }): () => boolean {
    return this.$events.on(this.$self, name, callback, options);
  }

  once(name: EventName, callback: (...args: unknown[]) => unknown, options?: boolean | { prepend?: boolean; global?: boolean }): () => boolean {
    return this.$events.once(this.$self, name, callback, options);
  }

  off(name: EventName, callback?: (...args: unknown[]) => unknown): void {
    this.$events.off(name, callback);
  }

  emit(...dispatch: unknown[]): void {
    const { name, args, thisArg } = splitDispatch(dispatch);
    this.$events.emit(this.$self, name, args, thisArg);
  }

  async parallel(...dispatch: unknown[]): Promise<void> {
    const { name, args, thisArg } = splitDispatch(dispatch);
    await this.$events.parallel(this.$self, name, args, thisArg);
  }

  async serial(...dispatch: unknown[]): Promise<unknown> {
    const { name, args, thisArg } = splitDispatch(dispatch);
    return this.$events.serial(this.$self, name, args, thisArg);
  }

  bail(...dispatch: unknown[]): unknown {
    const { name, args, thisArg } = splitDispatch(dispatch);
    return this.$events.bail(this.$self, name, args, thisArg);
  }

  waterfall(...dispatch: unknown[]): unknown {
    const { name, args, thisArg } = splitDispatch(dispatch);
    return this.$events.waterfall(this.$self, name, args, thisArg);
  }

  // -------------------------------------------------------------------------
  // Child contexts
  // -------------------------------------------------------------------------

  /** Create a child context inheriting all services of this one. */
  extend(meta?: Record<string | symbol, unknown>): Context {
    return new Context(this.$self, { meta });
  }

  /** Create a child context with an independent scope for service `name`. */
  isolate(name: string, label?: symbol): Context {
    const child = new Context(this.$self);
    child.$isolated.add(name);
    const childSelf = child.$self;
    childSelf.$scopeLabels.set(name, label ?? Symbol(`isolate:${name}`));
    return child;
  }

  /** Attach service-specific intercept metadata for plugins below this context. */
  intercept(name: string, config: unknown): Context {
    const child = new Context(this.$self);
    const childSelf = child.$self;
    childSelf.$intercepts.set(name, config);
    return child;
  }

  // -------------------------------------------------------------------------
  // Plugins
  // -------------------------------------------------------------------------

  /**
   * Load a plugin. Required injected services gate activation: a plugin whose
   * deps are not yet available stays pending and starts when they appear.
   */
  plugin<Config>(plugin: Plugin<Config> | ServiceClass<Config>, config?: Config): Fiber {
    const self = this.$self;
    if (self.$disposed) throw new HarnessError(KERNEL_ERROR_CODES.PLUGIN_DISPOSED, "Cannot load a plugin on a disposed context");
    const meta = describePlugin(plugin as Plugin<unknown>);
    const child = new Context(self, {});
    const fiber = new Fiber({ name: meta.name, ctx: child });
    (child.$self as Context).$fiber = fiber;
    if (missingDeps(fiber, meta).length > 0) {
      fiber.markPending();
      self.$root.$pending.push({ fiber, meta, config, child, active: false });
      return fiber;
    }
    startPlugin(self.$root, { fiber, meta, config, child, active: false });
    return fiber;
  }

  /**
   * Run `callback` once the injected services become available. The callback
   * receives the plugin scope context; its registrations are disposed with the
   * returned fiber.
   */
  inject<Config>(inject: Inject, callback: (ctx: Context) => unknown, config?: Config): Fiber {
    const meta: PluginMeta = {
      name: callback.name || "ctx.inject",
      inject: normalizeInject(inject),
      reusable: false,
      serviceClass: false,
      functionPlugin: false,
      plugin: callback as unknown as Plugin<unknown>,
    };
    const self = this.$self;
    const child = new Context(self, {});
    const fiber = new Fiber({ name: meta.name, ctx: child });
    (child.$self as Context).$fiber = fiber;
    if (missingDeps(fiber, meta).length > 0) {
      fiber.markPending();
      self.$root.$pending.push({ fiber, meta, config: { callback, config }, child, active: false });
      return fiber;
    }
    startInjected(self.$root, { fiber, meta, config: { callback, config }, child, active: false });
    return fiber;
  }

  // -------------------------------------------------------------------------
  // Logging
  // -------------------------------------------------------------------------

  logger(scope = ""): Logger {
    return this.$root.$loggerService.logger(scope);
  }

  // -------------------------------------------------------------------------
  // Disposal
  // -------------------------------------------------------------------------

  dispose(): Promise<void> {
    const self = this.$self;
    if (self.$disposal) return self.$disposal;
    self.$disposed = true;
    self.$disposal = (async () => {
      self.$events.clearOwner(self);
      if (self.$parent) self.$parent.$children.delete(self);
      const cleanups = self.$cleanups.splice(0).reverse();
      let firstError: unknown;
      for (const cleanup of cleanups) {
        try {
          await cleanup();
        } catch (error) {
          firstError ??= error;
        }
      }
      for (const child of [...self.$children]) {
        try {
          await (child as Context).dispose();
        } catch (error) {
          firstError ??= error;
        }
      }
      self.$children.clear();
      self.$services.clear();
      self.$accessors.clear();
      if (self.$fiber && self.$fiber.state !== FiberState.Disposed) self.$fiber.state = FiberState.Disposed;
      if (firstError !== undefined) throw firstError;
    })();
    return self.$disposal;
  }

  /** True for any context proxy created by this module. */
  static is(value: unknown): value is Context {
    return Boolean(value) && typeof value === "object" && (value as Record<symbol, unknown>)[CONTEXT_BRAND] === true;
  }

  static readonly root: unique symbol = symbols.root as never;
  static readonly effect: unique symbol = Symbol.for("legion.context.effect") as never;
  static readonly filter: unique symbol = symbols.filter as never;
  static readonly isolate: unique symbol = symbols.isolate as never;
  static readonly intercept: unique symbol = symbols.intercept as never;
}

let contextId = 1;
function nextContextId(): number {
  return contextId++;
}

function labelFor(ctx: Context, name: string): symbol {
  return ctx.$scopeLabels.get(name) ?? ROOT_LABEL;
}

export function resolveService(ctx: Context, name: string): unknown {
  const label = labelFor(ctx, name);
  for (let current: Context | undefined = ctx; current; current = current.$parent) {
    const record = current.$services.get(name);
    if (record) {
      if (record.label === label) return record.value;
      if (current.$isolated.has(name)) return undefined;
      continue;
    }
    if (current.$isolated.has(name)) return undefined;
  }
  return undefined;
}

function splitDispatch(dispatch: unknown[]): { name: EventName; args: unknown[]; thisArg?: Context } {
  if (dispatch.length >= 2 && Context.is(dispatch[0])) {
    return {
      name: dispatch[1] as EventName,
      args: dispatch.slice(2),
      thisArg: dispatch[0] as Context,
    };
  }
  return { name: dispatch[0] as EventName, args: dispatch.slice(1) };
}

function missingDeps(fiber: Fiber, meta: PluginMeta): string[] {
  const missing: string[] = [];
  for (const name of meta.inject.required) {
    if (!fiber.ctx.has(name)) missing.push(name);
  }
  return missing;
}

function notifyServiceChange(ctx: Context): void {
  const root = ctx.$root;
  if (root.$retrying) return;
  root.$retrying = true;
  try {
    retryPendingPlugins(root);
  } finally {
    root.$retrying = false;
  }
}

function retryPendingPlugins(root: Context): void {
  for (;;) {
    let progressed = false;
    for (const record of [...root.$pending]) {
      if (record.active) continue;
      if (record.fiber.disposed) {
        root.$pending = root.$pending.filter((candidate) => candidate !== record);
        continue;
      }
      if (missingDeps(record.fiber, record.meta).length > 0) continue;
      root.$pending = root.$pending.filter((candidate) => candidate !== record);
      record.active = true;
      progressed = true;
      if (record.meta.name === "ctx.inject") {
        startInjected(root, record);
      } else {
        startPlugin(root, record);
      }
    }
    if (!progressed) break;
  }
}

function startPlugin(root: Context, record: PendingPlugin): void {
  const { fiber, meta } = record;
  record.active = true;
  fiber.markActive();
  const ctx = record.child as Context;
  try {
    let parsedConfig: unknown = record.config;
    if (meta.Config) parsedConfig = meta.Config.parse(record.config ?? {});
    const plugin = meta.plugin;
    let result: unknown;
    if (meta.serviceClass) {
      const ServiceCtor = plugin as unknown as new (ctx: Context, config: unknown) => Service<unknown>;
      const instance = new ServiceCtor(ctx, parsedConfig);
      const serviceName = (ServiceCtor as unknown as { provide?: string }).provide;
      const exposedName = serviceName || (typeof instance.name === "string" ? instance.name : "");
      if (exposedName) ctx.provide(exposedName, instance);
      if (typeof instance.start === "function") result = instance.start();
      ctx.effect(() => () => {
        if (typeof instance.dispose === "function") return instance.dispose();
      });
    } else if (meta.functionPlugin) {
      result = (plugin as (ctx: Context, config: unknown) => unknown)(ctx, parsedConfig);
    } else {
      const object = plugin as { apply(ctx: Context, config: unknown): unknown };
      result = object.apply(ctx, parsedConfig);
    }
    if (isThenable(result)) {
      Promise.resolve(result).catch((error: unknown) => {
        fiber.error = error;
        root.$loggerService.logger("kernel").error(`Plugin "${meta.name}" failed:`, error);
        void fiber.dispose().catch(() => undefined);
      });
    }
  } catch (error) {
    fiber.error = error;
    void fiber.dispose().catch(() => undefined);
    if (root.$loggerService) root.$loggerService.logger("kernel").error(`Plugin "${meta.name}" failed:`, error);
  }
}

function startInjected(root: Context, record: PendingPlugin): void {
  const { fiber, meta, config } = record;
  record.active = true;
  fiber.markActive();
  const ctx = record.child as Context;
  const payload = (config ?? {}) as { callback?: (ctx: Context) => unknown };
  try {
    const result = payload.callback?.(ctx);
    if (isThenable(result)) {
      Promise.resolve(result).catch((error: unknown) => {
        fiber.error = error;
        root.$loggerService.logger("kernel").error(`Injected plugin "${meta.name}" failed:`, error);
        void fiber.dispose().catch(() => undefined);
      });
    }
  } catch (error) {
    fiber.error = error;
    void fiber.dispose().catch(() => undefined);
  }
}
