/**
 * Layered scoping primitives.
 *
 * A scope is a named isolation boundary (a tool scope, an agent scope, a
 * session scope). Scoped layer stacks let nested scopes override values
 * without mutating their parents; lookups walk the stack from the most
 * recently pushed layer outwards.
 *
 * Ported from `@deepseek-ai/dsh-scope` (ScopeKey, ScopeLayer, ScopedLayers) for
 * the dependency-free Legion kernel.
 *
 * @module legion/kernel/scope
 */

import { HarnessError, KERNEL_ERROR_CODES } from "./errors.js";

/** A validated, non-empty scope name. */
export type ScopeKey = string;

export function scopeKey(name: string): ScopeKey {
  const value = name.trim();
  if (!value) throw new HarnessError(KERNEL_ERROR_CODES.SCOPE_INVALID, "A scope key must be a non-empty string");
  return value;
}

/** One immutable layer: a scope key plus the values it contributes. */
export interface ScopeLayer<Value> {
  readonly scope: ScopeKey;
  readonly values: ReadonlyMap<string, Value>;
}

export function scopeLayer<Value>(scope: string, values: Iterable<readonly [string, Value]>): ScopeLayer<Value> {
  return { scope: scopeKey(scope), values: new Map(values) };
}

/**
 * A stack of named layers with override and fallback lookup.
 *
 * Layers are ordered by push order; the last pushed layer has the highest
 * priority. `get` walks the stack backwards. Disposing a layer removes it.
 */
export class ScopedLayers<Value> {
  private readonly stack: Array<ScopeLayer<Value>> = [];

  get size(): number {
    return this.stack.length;
  }

  /** The scope keys currently active, lowest priority first. */
  listScopes(): ScopeKey[] {
    return this.stack.map((layer) => layer.scope);
  }

  hasScope(scope: string): boolean {
    return this.stack.some((layer) => layer.scope === scope);
  }

  /** Push a layer and return an idempotent disposer. */
  push(layer: ScopeLayer<Value>): () => void {
    this.stack.push(layer);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const index = this.stack.lastIndexOf(layer);
      if (index >= 0) this.stack.splice(index, 1);
    };
  }

  /** Highest-priority value for `key`, walking layers newest-first. */
  get(key: string): Value | undefined {
    for (let index = this.stack.length - 1; index >= 0; index--) {
      const value = this.stack[index].values.get(key);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /** Every distinct key visible across all layers, lowest priority first. */
  keys(): string[] {
    const seen = new Set<string>();
    const output: string[] = [];
    for (const layer of this.stack) {
      for (const key of layer.values.keys()) {
        if (seen.has(key)) continue;
        seen.add(key);
        output.push(key);
      }
    }
    return output;
  }

  /** A snapshot map of effective values (newest layer wins). */
  snapshot(): Map<string, Value> {
    const output = new Map<string, Value>();
    for (const layer of this.stack) {
      for (const [key, value] of layer.values) output.set(key, value);
    }
    return output;
  }

  clear(): void {
    this.stack.length = 0;
  }
}

/**
 * A convenience wrapper used by registries that expose per-scope allow/deny
 * sets: values registered at a scope are visible in that scope and its
 * children, unless a louder layer overrides them.
 */
export class ScopedRegistry<Value> {
  private readonly layers = new ScopedLayers<Value>();

  register(scope: string, name: string, value: Value): () => void {
    return this.layers.push(scopeLayer(scope, [[name, value]]));
  }

  get(name: string): Value | undefined {
    return this.layers.get(name);
  }

  keys(): string[] {
    return this.layers.keys();
  }

  get empty(): boolean {
    return this.layers.size === 0;
  }
}
