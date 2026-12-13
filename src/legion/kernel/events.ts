/**
 * Event dispatch for contexts.
 *
 * Implements the Cordis dispatch modes: `emit` (sync, ignore returns),
 * `parallel` (await every listener), `serial` (await in order until bail),
 * `bail` (sync, stop on first bail), and `waterfall` (listeners wrap a final
 * `next` continuation).
 *
 * Listeners are owned by a context: dispatching on a child context runs the
 * child's listeners first, then bubbles to ancestors. Disposing a context
 * removes every listener it owns.
 *
 * @module legion/kernel/events
 */

import type { Context } from "./context.js";

export type EventName = string | symbol;

export interface EventOptions {
  /** Add the listener before existing listeners for the same event. */
  prepend?: boolean;
  /** Receive the event regardless of context filter checks. */
  global?: boolean;
}

export interface ListenerRecord {
  readonly name: EventName;
  readonly callback: (...args: unknown[]) => unknown;
  readonly prepend: boolean;
  readonly once: boolean;
  readonly global: boolean;
  readonly owner: Context;
  disposed: boolean;
}

function isBailValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

export class EventBus {
  private readonly listeners = new Map<EventName, ListenerRecord[]>();

  on(
    owner: Context,
    name: EventName,
    callback: (...args: unknown[]) => unknown,
    options: boolean | EventOptions = {},
  ): () => boolean {
    const normalized = typeof options === "boolean" ? { prepend: options } : options;
    const record: ListenerRecord = {
      name,
      callback,
      prepend: Boolean(normalized.prepend),
      once: false,
      global: Boolean(normalized.global),
      owner,
      disposed: false,
    };
    return this.register(record);
  }

  once(
    owner: Context,
    name: EventName,
    callback: (...args: unknown[]) => unknown,
    options: boolean | EventOptions = {},
  ): () => boolean {
    const normalized = typeof options === "boolean" ? { prepend: options } : options;
    const record: ListenerRecord = {
      name,
      callback,
      prepend: Boolean(normalized.prepend),
      once: true,
      global: Boolean(normalized.global),
      owner,
      disposed: false,
    };
    return this.register(record);
  }

  off(name: EventName, callback?: (...args: unknown[]) => unknown): void {
    const list = this.listeners.get(name);
    if (!list) return;
    for (const record of list) {
      if (callback && record.callback !== callback) continue;
      record.disposed = true;
    }
    this.listeners.set(
      name,
      list.filter((record) => !record.disposed),
    );
    if (this.listeners.get(name)?.length === 0) this.listeners.delete(name);
  }

  /** Remove every listener owned by `owner`. */
  clearOwner(owner: Context): void {
    for (const [name, list] of this.listeners) {
      const retained = list.filter((record) => record.owner !== owner);
      if (retained.length === 0) this.listeners.delete(name);
      else this.listeners.set(name, retained);
    }
  }

  /** Ordered (bubbling) listener list for a dispatch from `ctx`. */
  private collect(ctx: Context, name: EventName): Array<{ record: ListenerRecord; thisArg: Context }> {
    const output: Array<{ record: ListenerRecord; thisArg: Context }> = [];
    for (let current: Context | undefined = ctx; current; current = current.$parent) {
      const list = this.listeners.get(name);
      if (list && list.length > 0) {
        const own = list.filter((record) => record.owner === current && !record.disposed);
        for (const record of own) output.push({ record, thisArg: ctx });
      }
    }
    return output;
  }

  emit(
    ctx: Context,
    name: EventName,
    args: unknown[],
    thisArg?: Context,
  ): void {
    for (const entry of this.collect(ctx, name)) {
      this.invoke(entry.record, entry.thisArg, args);
    }
  }

  async parallel(ctx: Context, name: EventName, args: unknown[], thisArg?: Context): Promise<void> {
    const entries = this.collect(ctx, name);
    await Promise.allSettled(
      entries.map((entry) => Promise.resolve().then(() => this.invoke(entry.record, entry.thisArg, args))),
    );
  }

  async serial(ctx: Context, name: EventName, args: unknown[], thisArg?: Context): Promise<unknown> {
    for (const entry of this.collect(ctx, name)) {
      const value = await this.invoke(entry.record, entry.thisArg, args);
      if (isBailValue(value)) return value;
    }
    return undefined;
  }

  bail(ctx: Context, name: EventName, args: unknown[], thisArg?: Context): unknown {
    for (const entry of this.collect(ctx, name)) {
      const value = this.invoke(entry.record, entry.thisArg, args);
      if (isBailValue(value)) return value;
    }
    return undefined;
  }

  /**
   * Compose listeners around the caller-provided final `next` argument.
   *
   * The last element of `args` is the innermost continuation; it is not passed
   * as a regular argument to the first listener but as its last argument.
   */
  waterfall(ctx: Context, name: EventName, args: unknown[], thisArg?: Context): unknown {
    const entries = this.collect(ctx, name);
    if (entries.length === 0) {
      return (args[args.length - 1] as (...inner: unknown[]) => unknown)(...args.slice(0, -1));
    }
    const finalNext = args[args.length - 1] as (...inner: unknown[]) => unknown;
    const regular = args.slice(0, -1);
    let chain: (...inner: unknown[]) => unknown = (...inner) => finalNext(...inner);
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      const inner = chain;
      chain = (...innerArgs) => this.invoke(entry.record, entry.thisArg, [...innerArgs, inner]);
    }
    return chain(...regular);
  }

  private invoke(record: ListenerRecord, thisArg: Context, args: unknown[]): unknown {
    if (record.disposed) return undefined;
    if (record.once) {
      record.disposed = true;
      const list = this.listeners.get(record.name);
      if (list) this.listeners.set(record.name, list.filter((candidate) => candidate !== record));
    }
    return record.callback.apply(thisArg, args);
  }

  private register(record: ListenerRecord): () => boolean {
    if (record.owner.$disposed) {
      record.disposed = true;
      return () => false;
    }
    const list = this.listeners.get(record.name) ?? [];
    if (record.prepend) list.unshift(record);
    else list.push(record);
    this.listeners.set(record.name, list);
    return () => {
      if (record.disposed) return false;
      record.disposed = true;
      const current = this.listeners.get(record.name);
      if (current) {
        const retained = current.filter((candidate) => candidate !== record);
        if (retained.length === 0) this.listeners.delete(record.name);
        else this.listeners.set(record.name, retained);
      }
      return true;
    };
  }
}
