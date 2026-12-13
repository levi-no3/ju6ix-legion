/**
 * Base class for context services.
 *
 * A service subclass declares its context property name with
 * `static provide = "llm"`, optional `static inject` dependencies and an
 * optional `static Config` schema. Passing the class to `ctx.plugin()`
 * instantiates it, registers it as `ctx.llm`, and disposes it with its fiber.
 *
 * @module legion/kernel/service
 */

import type { Context } from "./context.js";
import type { Inject } from "./registry.js";
import type { Schema } from "./schema.js";

export abstract class Service<Config = void> {
  /** Required/optional services this service needs before it can start. */
  static inject?: Inject;
  /** Schema used to validate the plugin config. */
  static Config?: Schema<unknown>;
  /** Whether more than one instance of this plugin may be loaded. */
  static reusable?: boolean;
  /** Context property name this service is exposed under. */
  static provide?: string;

  /** The plugin context this service is bound to. */
  readonly ctx: Context;
  /** The service name (empty when the service is not exposed on `ctx`). */
  readonly name: string;

  constructor(ctx: Context, name?: string) {
    this.ctx = ctx;
    const declared = (this.constructor as typeof Service).provide;
    this.name = name ?? declared ?? "";
  }

  /** Optional lifecycle hook invoked after the service is registered. */
  start?(): void | Promise<void>;

  /** Optional lifecycle hook invoked before the owning context is disposed. */
  dispose?(): void | Promise<void>;
}
