import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";

const PLACEHOLDER = "[redacted]";
const MIN_SECRET_LENGTH = 4;

export class SecretRedactor extends Service {
  static provide = "redactor";

  private readonly secrets = new Set<string>();

  constructor(ctx: Context) {
    super(ctx);
  }

  addSecret(value: string | undefined): () => void {
    if (!value || value.length < MIN_SECRET_LENGTH) return () => {};
    this.secrets.add(value);
    return () => this.secrets.delete(value);
  }

  hasSecrets(): boolean {
    return this.secrets.size > 0;
  }

  redact(value: string): string {
    if (this.secrets.size === 0) return value;
    let output = value;
    const ordered = [...this.secrets].sort((left, right) => right.length - left.length);
    for (const secret of ordered) output = output.split(secret).join(PLACEHOLDER);
    return output;
  }

  redactDeep<T>(value: T): T {
    if (typeof value === "string") return this.redact(value) as T;
    if (Array.isArray(value)) return value.map((entry) => this.redactDeep(entry)) as T;
    if (value && typeof value === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        output[key] = this.redactDeep(entry);
      }
      return output as T;
    }
    return value;
  }

  dispose(): void {
    this.secrets.clear();
  }
}
