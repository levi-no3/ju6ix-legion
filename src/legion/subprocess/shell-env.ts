/**
 * Shell environment registry and credential scrubbing.
 *
 * @module legion/subprocess/shell-env
 */

import os from "node:os";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import {
  LEGION_ENV_PREFIX,
  type ShellEnvContributor,
  type ShellEnvExecution,
  type ShellEnvOptions,
  type ShellEnvVariableInfo,
} from "./types.js";

/** Names that look like credentials and are not forwarded implicitly. */
export const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN|CREDENTIAL|AUTH/i;

/**
 * Build the child environment: the ambient environment minus credential-shaped
 * names and every managed-prefix fact, then the caller's explicit entries.
 * An `undefined` entry removes a name from the result.
 */
export function scrubbedParentEnv(
  extra: NodeJS.ProcessEnv = {},
  options: { prefix?: string; env?: NodeJS.ProcessEnv; sensitivePattern?: RegExp } = {},
): Record<string, string> {
  const source = options.env ?? process.env;
  const prefix = (options.prefix ?? LEGION_ENV_PREFIX).toUpperCase();
  const pattern = options.sensitivePattern ?? SENSITIVE_ENV_PATTERN;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (pattern.test(key)) continue;
    if (key.toUpperCase().startsWith(prefix)) continue;
    result[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

function reservedKeys(prefix: string): Set<string> {
  return new Set([
    `${prefix}HOME`,
    `${prefix}SHELL`,
    `${prefix}SESSION_ID`,
    `${prefix}NODE_EXECUTABLE`,
  ]);
}

/** Registry of trusted, per-execution managed environment variables. */
export class ShellEnvRegistry extends Service {
  static provide = "shellEnv";

  private readonly prefix: string;
  private readonly home: string;
  private readonly contributors = new Map<string, ShellEnvContributor>();
  private readonly owners = new Map<string, string>();

  constructor(ctx: Context, options: ShellEnvOptions = {}) {
    super(ctx);
    this.prefix = (options.prefix ?? LEGION_ENV_PREFIX).toUpperCase();
    this.home = path.resolve(options.home ?? process.env.JU6IX_HOME ?? path.join(os.homedir(), ".ju6ix-legion"));
  }

  /** Register a contributor; registration is disposed with the context. */
  register(contributor: ShellEnvContributor): () => void {
    if (contributor.name.trim().length === 0) {
      throw new Error("shell environment contributor name must be non-empty.");
    }
    if (this.contributors.has(contributor.name)) {
      throw new Error(`shell environment contributor "${contributor.name}" is already registered.`);
    }
    const reserved = reservedKeys(this.prefix);
    for (const [key, variable] of Object.entries(contributor.variables)) {
      if (!key.startsWith(this.prefix) || !/^[A-Z][A-Z0-9_]*$/.test(key.slice(this.prefix.length))) {
        throw new Error(`Contributor "${contributor.name}" declared invalid key "${key}".`);
      }
      if (reserved.has(key)) {
        throw new Error(`Contributor "${contributor.name}" cannot own reserved key "${key}".`);
      }
      if (variable.description.trim().length === 0) {
        throw new Error(`Contributor "${contributor.name}" must describe "${key}".`);
      }
      const owner = this.owners.get(key);
      if (owner !== undefined) {
        throw new Error(`Shell environment key "${key}" is already owned by "${owner}".`);
      }
    }
    this.contributors.set(contributor.name, contributor);
    for (const key of Object.keys(contributor.variables)) this.owners.set(key, contributor.name);
    const dispose = (): void => {
      this.contributors.delete(contributor.name);
      for (const key of Object.keys(contributor.variables)) {
        if (this.owners.get(key) === contributor.name) this.owners.delete(key);
      }
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Build the managed overlay for one execution. */
  collect(execution: ShellEnvExecution = {}): Readonly<Record<string, string>> {
    const values: Record<string, string> = {
      [`${this.prefix}HOME`]: this.home,
      [`${this.prefix}SHELL`]: "1",
      [`${this.prefix}NODE_EXECUTABLE`]: process.execPath,
    };
    if (execution.sessionId !== undefined) values[`${this.prefix}SESSION_ID`] = execution.sessionId;
    for (const contributor of [...this.contributors.values()].sort((left, right) => left.name.localeCompare(right.name))) {
      const resolved = contributor.resolve(execution);
      for (const [key, value] of Object.entries(resolved)) {
        if (!Object.hasOwn(contributor.variables, key)) {
          throw new Error(`Contributor "${contributor.name}" returned undeclared key "${key}".`);
        }
        if (value === undefined) continue;
        if (typeof value !== "string") {
          throw new Error(`Contributor "${contributor.name}" returned a non-string value for "${key}".`);
        }
        values[key] = value;
      }
    }
    return Object.freeze(values);
  }

  /** Enumerate contributed variables without resolving values. */
  list(): ShellEnvVariableInfo[] {
    return [...this.contributors.values()]
      .flatMap((contributor) =>
        Object.entries(contributor.variables).map(([key, variable]) => ({
          key,
          description: variable.description,
          contributor: contributor.name,
        })),
      )
      .sort((left, right) => left.key.localeCompare(right.key));
  }
}
