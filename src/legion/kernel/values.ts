/**
 * JSON value helpers, deep freeze/clone/equality.
 *
 * Adapted from MIT-licensed upstream code. See THIRD_PARTY_NOTICES.md for
 * attribution. Only Node.js builtins are used.
 *
 * @module legion/kernel/values
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (isJsonPrimitive(value)) return true;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item));
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (!isJsonValue(value[key])) return false;
    }
    return true;
  }
  return false;
}

/** Throw a TypeError when `value` is not a JSON value. */
export function assertJsonValue(value: unknown, label = "value"): asserts value is JsonValue {
  if (!isJsonValue(value)) throw new TypeError(`${label} is not a JSON value`);
}

/**
 * Recursively freeze plain objects and arrays. Functions and class instances
 * are returned untouched; cycles are tolerated.
 */
export function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object") return value;
  const object = value as unknown as object;
  if (seen.has(object)) return value;
  seen.add(object);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item, seen);
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key], seen);
  } else {
    return value;
  }
  return Object.freeze(value);
}

/** Deep clone plain data using structuredClone, falling back to JSON. */
export function cloneJson<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to the JSON round-trip for values structuredClone rejects.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Structural equality for JSON-like values. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!deepEqual(left[index], right[index])) return false;
    }
    return true;
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
      if (!deepEqual(left[key], right[key])) return false;
    }
    return true;
  }
  return false;
}

/** Return a copy of `value` with `undefined` object fields removed. */
export function compactObject<T extends Record<string, unknown>>(value: T): Partial<T> {
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (value[key] !== undefined) output[key] = value[key];
  }
  return output as Partial<T>;
}

/** Assert a value is a plain object; throws a TypeError otherwise. */
export function expectPlainObject(value: unknown, label = "value"): Record<string, unknown> {
  if (!isPlainObject(value)) throw new TypeError(`${label} must be a plain object`);
  return value;
}

/** Read a string field from an unknown record, with a fallback. */
export function stringField(input: unknown, key: string, fallback = ""): string {
  if (!isPlainObject(input)) return fallback;
  const value = input[key];
  return typeof value === "string" ? value : fallback;
}

/** Read a boolean field from an unknown record, with a fallback. */
export function booleanField(input: unknown, key: string, fallback = false): boolean {
  if (!isPlainObject(input)) return fallback;
  const value = input[key];
  return typeof value === "boolean" ? value : fallback;
}
