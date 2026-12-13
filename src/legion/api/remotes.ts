/**
 * Application remote assembly.
 *
 * Records which Remote namespaces and forwarded Host events this application
 * exposes to clients. The gateway owns transport; this service owns selection.
 *
 * @module legion/api/remotes
 */

import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";

export interface RemoteNamespaceInfo {
  name: string;
  description?: string;
  registeredAt: number;
}

export interface ForwardedEventInfo {
  name: string;
  description?: string;
}

/**
 * The `ctx.remotes` selection registry.
 */
export class RemotesService extends Service {
  static provide = "remotes";

  private readonly namespaces = new Map<string, RemoteNamespaceInfo>();
  private readonly events = new Map<string, ForwardedEventInfo>();

  constructor(ctx: Context) {
    super(ctx);
  }

  /** Expose one Remote namespace; returns its disposer. */
  registerNamespace(name: string, description?: string): () => void {
    if (!name.trim()) throw new Error("A Remote namespace name must be non-empty.");
    if (this.namespaces.has(name)) throw new Error(`Remote namespace "${name}" is already registered.`);
    const info: RemoteNamespaceInfo = {
      name,
      ...(description === undefined ? {} : { description }),
      registeredAt: Date.now(),
    };
    this.namespaces.set(name, info);
    this.ctx.emit("remotes/changed", { name });
    return () => {
      if (this.namespaces.get(name) === info) this.namespaces.delete(name);
      this.ctx.emit("remotes/changed", { name });
    };
  }

  /** Expose one forwarded event name; returns its disposer. */
  forwardEvent(name: string, description?: string): () => void {
    if (!name.trim()) throw new Error("A forwarded event name must be non-empty.");
    if (this.events.has(name)) throw new Error(`Forwarded event "${name}" is already registered.`);
    const info: ForwardedEventInfo = {
      name,
      ...(description === undefined ? {} : { description }),
    };
    this.events.set(name, info);
    return () => {
      if (this.events.get(name) === info) this.events.delete(name);
    };
  }

  /** Mounted namespaces in registration order. */
  list(): RemoteNamespaceInfo[] {
    return [...this.namespaces.values()];
  }

  /** Forwarded Host events in registration order. */
  forwardedEvents(): ForwardedEventInfo[] {
    return [...this.events.values()];
  }
}
