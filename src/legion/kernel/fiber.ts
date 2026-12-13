/**
 * Plugin fibers: the lifecycle handle for one plugin instance.
 *
 * A fiber starts `pending` when its required injected services are not yet
 * available, becomes `active` once the plugin has run, and ends `disposed`
 * after its registrations are torn down.
 *
 * @module legion/kernel/fiber
 */

import { HarnessError, KERNEL_ERROR_CODES } from "./errors.js";
import type { Context } from "./context.js";

export enum FiberState {
  Pending = "pending",
  Active = "active",
  Disposed = "disposed",
}

let nextFiberId = 1;

export interface FiberOptions {
  readonly name: string;
  readonly ctx: Context;
}

export class Fiber {
  readonly id: number;
  readonly name: string;
  readonly ctx: Context;
  state: FiberState = FiberState.Pending;
  error: unknown;

  private disposal: Promise<void> | undefined;

  constructor(options: FiberOptions) {
    this.id = nextFiberId++;
    this.name = options.name;
    this.ctx = options.ctx;
  }

  get pending(): boolean {
    return this.state === FiberState.Pending;
  }

  get active(): boolean {
    return this.state === FiberState.Active;
  }

  get disposed(): boolean {
    return this.state === FiberState.Disposed;
  }

  /** Register a disposer that runs when the fiber's context is disposed. */
  effect(cleanup: () => unknown): void {
    if (this.state === FiberState.Disposed) {
      try {
        void cleanup();
      } catch {
        // Best effort.
      }
      return;
    }
    this.ctx.effect(cleanup);
  }

  markActive(): void {
    if (this.state !== FiberState.Pending) {
      throw new HarnessError(KERNEL_ERROR_CODES.PLUGIN_DISPOSED, `Plugin "${this.name}" is not pending`);
    }
    this.state = FiberState.Active;
  }

  markPending(): void {
    if (this.state === FiberState.Disposed) return;
    this.state = FiberState.Pending;
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.state = FiberState.Disposed;
    this.disposal = this.ctx.dispose();
    return this.disposal;
  }
}
