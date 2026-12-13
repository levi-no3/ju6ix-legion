/**
 * Plugin descriptions and dependency injection helpers.
 *
 * A plugin is one of:
 * - a plain function `(ctx, config) => void` (or async),
 * - an object `{ name, inject, Config, apply }`,
 * - a `Service` subclass (`ctx.plugin(MyService, config?)`).
 *
 * @module legion/kernel/registry
 */

import { Service } from "./service.js";
import type { Schema } from "./schema.js";

/** Declared service dependencies of a plugin. */
export type Inject = string[] | { required?: string[]; optional?: string[] };

export interface NormalizedInject {
  required: string[];
  optional: string[];
}

export function normalizeInject(inject: Inject | undefined): NormalizedInject {
  if (!inject) return { required: [], optional: [] };
  if (Array.isArray(inject)) {
    return { required: [...new Set(inject)].filter(Boolean), optional: [] };
  }
  const required = Array.isArray(inject.required) ? [...new Set(inject.required)].filter(Boolean) : [];
  const optional = Array.isArray(inject.optional)
    ? [...new Set(inject.optional)].filter((name) => Boolean(name) && !required.includes(name))
    : [];
  return { required, optional };
}

export interface PluginObject<Config = unknown> {
  name?: string;
  inject?: Inject;
  Config?: Schema<Config>;
  reusable?: boolean;
  apply(ctx: unknown, config: Config): unknown;
}

export type PluginFunction<Config = unknown> = (ctx: unknown, config: Config) => unknown;

export type Plugin<Config = unknown> = PluginObject<Config> | PluginFunction<Config>;

export type ServiceClass<Config = unknown> = new (ctx: never, config: Config) => Service<Config>;

export interface PluginMeta {
  name: string;
  inject: NormalizedInject;
  Config?: Schema<unknown>;
  reusable: boolean;
  /** True when the plugin is a `Service` subclass to instantiate. */
  serviceClass: boolean;
  /** True when the plugin is a plain function. */
  functionPlugin: boolean;
  /** The original plugin value. */
  plugin: Plugin<unknown> | ServiceClass<unknown>;
}

export function isServiceClass(value: unknown): value is ServiceClass<unknown> {
  return typeof value === "function" && value.prototype instanceof Service;
}

function isClassFunction(value: unknown): value is new (...args: never[]) => object {
  if (typeof value !== "function") return false;
  const source = Function.prototype.toString.call(value);
  return /^class\b/.test(source) || value.prototype?.constructor === value;
}

export function describePlugin(plugin: Plugin<unknown> | ServiceClass<unknown>): PluginMeta {
  if (typeof plugin === "function") {
    if (isServiceClass(plugin)) {
      const ctor = plugin as unknown as typeof Service;
      return {
        name: plugin.name || "anonymous service",
        inject: normalizeInject(ctor.inject),
        Config: ctor.Config,
        reusable: Boolean(ctor.reusable),
        serviceClass: true,
        functionPlugin: false,
        plugin,
      };
    }
    if (isClassFunction(plugin)) {
      const ctor = plugin as unknown as {
        inject?: Inject;
        Config?: Schema<unknown>;
        reusable?: boolean;
        name?: string;
      };
      return {
        name: plugin.name || "anonymous plugin",
        inject: normalizeInject(ctor.inject),
        Config: ctor.Config,
        reusable: Boolean(ctor.reusable),
        serviceClass: false,
        functionPlugin: false,
        plugin,
      };
    }
    return {
      name: (plugin as { name?: string }).name || "anonymous plugin",
      inject: { required: [], optional: [] },
      reusable: false,
      serviceClass: false,
      functionPlugin: true,
      plugin,
    };
  }
  if (plugin && typeof plugin === "object") {
    return {
      name: plugin.name || "anonymous plugin",
      inject: normalizeInject(plugin.inject),
      Config: plugin.Config,
      reusable: Boolean(plugin.reusable),
      serviceClass: false,
      functionPlugin: false,
      plugin,
    };
  }
  return {
    name: "invalid plugin",
    inject: { required: [], optional: [] },
    reusable: false,
    serviceClass: false,
    functionPlugin: false,
    plugin: plugin as Plugin<unknown>,
  };
}
