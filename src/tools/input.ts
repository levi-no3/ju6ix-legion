export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

export function asObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new InputError("arguments must be a JSON object");
  }
  return input as Record<string, unknown>;
}

export function requiredString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new InputError(`"${key}" must be a non-empty string`);
  }
  return value;
}

export function stringAllowEmpty(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string") throw new InputError(`"${key}" must be a string`);
  return value;
}

export function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new InputError(`"${key}" must be a string`);
  return value;
}

export function optionalInt(
  input: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = input[key];
  if (value === undefined || value === null) return fallback;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(number) || !Number.isInteger(number)) {
    throw new InputError(`"${key}" must be an integer`);
  }
  return Math.min(max, Math.max(min, number));
}

export function optionalBool(
  input: Record<string, unknown>,
  key: string,
  fallback: boolean,
): boolean {
  const value = input[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "false") return value === "true";
  throw new InputError(`"${key}" must be a boolean`);
}

export function rawString(input: unknown, key: string): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

export function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} characters]`;
}
