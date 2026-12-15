/**
 * A small, dependency-free schema validator with defaults, coercion and JSON
 * Schema projection â€” the subset of Schemastery that the harness needs for
 * plugin configs, tool parameters and settings documents.
 *
 * Adapted from a MIT-licensed schema validator subset. See
 * THIRD_PARTY_NOTICES.md for attribution.
 *
 * @module legion/kernel/schema
 */

import { HarnessError, KERNEL_ERROR_CODES } from "./errors.js";
import { isPlainObject, type JsonValue } from "./values.js";

export type SchemaType =
  | "any"
  | "string"
  | "number"
  | "boolean"
  | "const"
  | "object"
  | "array"
  | "union"
  | "intersect"
  | "nullable"
  | "null";

export interface SchemaMeta<T> {
  default?: T | (() => T);
  required: boolean;
  description?: string;
}

export class SchemaError extends HarnessError {
  readonly issues: readonly string[];

  constructor(issues: readonly string[], message?: string) {
    super(KERNEL_ERROR_CODES.INVALID_CONFIG, message ?? issues[0] ?? "invalid configuration", {
      details: { issues },
    });
    this.name = "SchemaError";
    this.issues = issues;
  }
}

export interface ValidateSuccess<T> {
  ok: true;
  value: T;
}
export interface ValidateFailure {
  ok: false;
  issues: string[];
}
export type ValidateResult<T> = ValidateSuccess<T> | ValidateFailure;

export interface JsonSchemaNode {
  type?: string | string[];
  title?: string;
  description?: string;
  default?: JsonValue;
  required?: string[];
  properties?: Record<string, JsonSchemaNode>;
  additionalProperties?: boolean | JsonSchemaNode;
  items?: JsonSchemaNode;
  enum?: JsonValue[];
  const?: JsonValue;
  anyOf?: JsonSchemaNode[];
  allOf?: JsonSchemaNode[];
}

type InferShape<Shape extends Record<string, Schema<unknown>>> = {
  [Key in keyof Shape]: Shape[Key] extends Schema<infer Value> ? Value : never;
};

function coerceString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return undefined;
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function coerceBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "yes" || normalized === "1" || normalized === "on") return true;
    if (normalized === "false" || normalized === "no" || normalized === "0" || normalized === "off") return false;
  }
  return undefined;
}

export class Schema<T = unknown> {
  readonly type: SchemaType;
  readonly meta: SchemaMeta<T>;
  readonly shape: Record<string, Schema<unknown>>;
  readonly cases: Schema<unknown>[];
  readonly parts: Schema<unknown>[];
  readonly inner?: Schema<unknown>;
  readonly constValue?: T;

  private constructor(
    type: SchemaType,
    options: {
      meta?: Partial<SchemaMeta<T>>;
      shape?: Record<string, Schema<unknown>>;
      cases?: Schema<unknown>[];
      parts?: Schema<unknown>[];
      inner?: Schema<unknown>;
      constValue?: T;
    } = {},
  ) {
    this.type = type;
    this.meta = { required: false, ...options.meta };
    this.shape = options.shape ?? {};
    this.cases = options.cases ?? [];
    this.parts = options.parts ?? [];
    this.inner = options.inner;
    this.constValue = options.constValue;
  }

  static any(): Schema<unknown> {
    return new Schema<unknown>("any");
  }

  static string(): Schema<string> {
    return new Schema<string>("string");
  }

  static number(): Schema<number> {
    return new Schema<number>("number");
  }

  static boolean(): Schema<boolean> {
    return new Schema<boolean>("boolean");
  }

  static const<const Value extends JsonValue>(value: Value): Schema<Value> {
    return new Schema<Value>("const", { constValue: value });
  }

  static nullable<Inner extends Schema<unknown>>(inner: Inner): Schema<InferSchema<Inner> | null> {
    return new Schema<InferSchema<Inner> | null>("nullable", { inner });
  }

  static object<const Shape extends Record<string, Schema<unknown>>>(shape: Shape): Schema<InferShape<Shape>> {
    return new Schema<InferShape<Shape>>("object", { shape });
  }

  static array<Inner extends Schema<unknown>>(
    inner: Inner,
  ): Schema<Array<Inner extends Schema<infer Value> ? Value : unknown>> {
    return new Schema<Array<Inner extends Schema<infer Value> ? Value : unknown>>("array", { inner });
  }

  static union<const Cases extends readonly Schema<unknown>[]>(
    ...cases: Cases
  ): Schema<Cases[number] extends Schema<infer Value> ? Value : unknown> {
    return new Schema<Cases[number] extends Schema<infer Value> ? Value : unknown>("union", {
      cases: [...cases],
    });
  }

  static intersect<Left extends Schema<unknown>, Right extends Schema<unknown>>(
    left: Left,
    right: Right,
  ): Schema<(Left extends Schema<infer L> ? L : unknown) & (Right extends Schema<infer R> ? R : unknown)> {
    return new Schema<(Left extends Schema<infer L> ? L : unknown) & (Right extends Schema<infer R> ? R : unknown)>(
      "intersect",
      { parts: [left, right] },
    );
  }

  /** Runtime type guard built from a schema. */
  static is<Value>(schema: Schema<Value>, value: unknown): value is Value {
    return schema.validate(value).ok;
  }

  /** Attach a default value (also makes the property optional in objects). */
  default(value: T | (() => T)): Schema<T> {
    return new Schema<T>(this.type, { ...this.derivedOptions(), meta: { ...this.meta, default: value } });
  }

  /** Mark the value as required (objects reject when it is missing). */
  required(): Schema<T> {
    return new Schema<T>(this.type, { ...this.derivedOptions(), meta: { ...this.meta, required: true } });
  }

  /** Attach a human description used in docs and JSON Schema. */
  description(text: string): Schema<T> {
    return new Schema<T>(this.type, { ...this.derivedOptions(), meta: { ...this.meta, description: text } });
  }

  /** The default value, resolving factories. */
  getDefaultValue(): T | undefined {
    const value = this.meta.default;
    return typeof value === "function" ? (value as () => T)() : value;
  }

  validate(input: unknown, path = ""): ValidateResult<T> {
    const issues: string[] = [];
    const value = this.validateInto(input, path, issues);
    if (issues.length > 0) return { ok: false, issues };
    return { ok: true, value: value as T };
  }

  parse(input: unknown): T {
    const result = this.validate(input);
    if (!result.ok) throw new SchemaError(result.issues);
    return result.value;
  }

  toJSONSchema(): JsonSchemaNode {
    const node = this.buildJsonSchema();
    if (this.meta.description) node.description = this.meta.description;
    const defaultValue = this.getDefaultValue();
    if (defaultValue !== undefined) node.default = defaultValue as JsonValue;
    return node;
  }

  toString(): string {
    switch (this.type) {
      case "object":
        return `{ ${Object.entries(this.shape)
          .map(([key, schema]) => `${key}${schema.meta.required ? "" : "?"}: ${schema}`)
          .join(", ")} }`;
      case "array":
        return `(${this.inner})[]`;
      case "union":
        return this.cases.map((candidate) => String(candidate)).join(" | ");
      case "intersect":
        return this.parts.map((part) => String(part)).join(" & ");
      case "nullable":
        return `${this.inner} | null`;
      case "const":
        return JSON.stringify(this.constValue);
      default:
        return this.type;
    }
  }

  private derivedOptions(): {
    meta: Partial<SchemaMeta<T>>;
    shape: Record<string, Schema<unknown>>;
    cases: Schema<unknown>[];
    parts: Schema<unknown>[];
    inner?: Schema<unknown>;
    constValue?: T;
  } {
    return {
      meta: { ...this.meta },
      shape: this.shape,
      cases: this.cases,
      parts: this.parts,
      inner: this.inner,
      constValue: this.constValue,
    };
  }

  private validateInto(input: unknown, path: string, issues: string[]): unknown {
    if (input === undefined) {
      const defaultValue = this.getDefaultValue();
      if (defaultValue !== undefined) return defaultValue;
      if (this.meta.required) issues.push(`${path || "value"} is required`);
      return undefined;
    }
    switch (this.type) {
      case "any":
        return input;
      case "string": {
        const value = coerceString(input);
        if (value === undefined) {
          issues.push(`${path || "value"} must be a string`);
          return undefined;
        }
        return value;
      }
      case "number": {
        const value = coerceNumber(input);
        if (value === undefined) {
          issues.push(`${path || "value"} must be a number`);
          return undefined;
        }
        return value;
      }
      case "boolean": {
        const value = coerceBoolean(input);
        if (value === undefined) {
          issues.push(`${path || "value"} must be a boolean`);
          return undefined;
        }
        return value;
      }
      case "const": {
        if (input !== this.constValue) {
          issues.push(`${path || "value"} must equal ${JSON.stringify(this.constValue)}`);
          return undefined;
        }
        return input;
      }
      case "nullable": {
        if (input === null) return null;
        return this.inner?.validateInto(input, path, issues);
      }
      case "object": {
        if (!isPlainObject(input)) {
          issues.push(`${path || "value"} must be an object`);
          return undefined;
        }
        const output: Record<string, unknown> = {};
        for (const [key, schema] of Object.entries(this.shape)) {
          const fieldPath = path ? `${path}.${key}` : key;
          const value = schema.validateInto(input[key], fieldPath, issues);
          if (value !== undefined) output[key] = value;
        }
        return output;
      }
      case "array": {
        if (!Array.isArray(input)) {
          issues.push(`${path || "value"} must be an array`);
          return undefined;
        }
        const output: unknown[] = [];
        for (let index = 0; index < input.length; index++) {
          const fieldPath = `${path}[${index}]`;
          output.push(this.inner?.validateInto(input[index], fieldPath, issues));
        }
        return output;
      }
      case "union": {
        for (const candidate of this.cases) {
          const candidateIssues: string[] = [];
          const value = candidate.validateInto(input, path, candidateIssues);
          if (candidateIssues.length === 0) return value;
        }
        issues.push(`${path || "value"} does not match any allowed shape`);
        return undefined;
      }
      case "intersect": {
        if (!isPlainObject(input)) {
          issues.push(`${path || "value"} must be an object`);
          return undefined;
        }
        const output: Record<string, unknown> = { ...input };
        for (const part of this.parts) {
          const value = part.validateInto(input, path, issues);
          if (isPlainObject(value)) Object.assign(output, value);
        }
        return output;
      }
      default:
        return input;
    }
  }

  private buildJsonSchema(): JsonSchemaNode {
    switch (this.type) {
      case "any":
        return {};
      case "string":
        return { type: "string" };
      case "number":
        return { type: "number" };
      case "boolean":
        return { type: "boolean" };
      case "null":
        return { type: "null" };
      case "const":
        return { const: this.constValue as JsonValue };
      case "nullable": {
        const inner = this.inner?.buildJsonSchema() ?? {};
        const types = inner.type === undefined ? [] : Array.isArray(inner.type) ? inner.type : [inner.type];
        return { ...inner, type: [...types, "null"] };
      }
      case "object": {
        const properties: Record<string, JsonSchemaNode> = {};
        const required: string[] = [];
        for (const [key, schema] of Object.entries(this.shape)) {
          properties[key] = schema.toJSONSchema();
          if (schema.meta.required) required.push(key);
        }
        return {
          type: "object",
          properties,
          ...(required.length > 0 ? { required } : {}),
          additionalProperties: false,
        };
      }
      case "array":
        return { type: "array", items: this.inner?.buildJsonSchema() ?? {} };
      case "union":
        return { anyOf: this.cases.map((candidate) => candidate.buildJsonSchema()) };
      case "intersect":
        return { allOf: this.parts.map((part) => part.buildJsonSchema()) };
      default:
        return {};
    }
  }
}

type InferSchema<Inner> = Inner extends Schema<infer Value> ? Value : unknown;

/** Identity helper that preserves inference for a declared schema constant. */
export function defineSchema<Structure>(schema: Schema<Structure>): Schema<Structure> {
  return schema;
}

export const s = {
  any: (): Schema<unknown> => Schema.any(),
  string: (): Schema<string> => Schema.string(),
  number: (): Schema<number> => Schema.number(),
  boolean: (): Schema<boolean> => Schema.boolean(),
  const: <const Value extends JsonValue>(value: Value): Schema<Value> => Schema.const(value),
  object: <const Shape extends Record<string, Schema<unknown>>>(shape: Shape): Schema<InferShape<Shape>> =>
    Schema.object(shape),
  array: <Inner extends Schema<unknown>>(inner: Inner): Schema<Array<InferSchema<Inner>>> => Schema.array(inner),
  union: <const Cases extends readonly Schema<unknown>[]>(
    ...cases: Cases
  ): Schema<Cases[number] extends Schema<infer Value> ? Value : unknown> => Schema.union(...cases),
  nullable: <Inner extends Schema<unknown>>(inner: Inner): Schema<InferSchema<Inner> | null> => Schema.nullable(inner),
  intersect: <Left extends Schema<unknown>, Right extends Schema<unknown>>(
    left: Left,
    right: Right,
  ): Schema<InferSchema<Left> & InferSchema<Right>> => Schema.intersect(left, right),
};
