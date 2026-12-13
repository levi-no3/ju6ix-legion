import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUuid } from "../kernel/crypto.js";
import type { Context } from "../kernel/context.js";
import { CredentialStore } from "./credentials.js";
import type { CredentialRecord, CredentialSnapshot } from "./types.js";

export const CREDENTIALS_FILENAME = "credentials.json";
const DOCUMENT_VERSION = 1;

interface CredentialDocument extends CredentialSnapshot {
  version: typeof DOCUMENT_VERSION;
}

function defaultDirectory(): string {
  return path.join(os.homedir(), ".ju6ix-legion");
}

async function readDocument(file: string): Promise<CredentialSnapshot | undefined> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Credentials document ${file} is not valid JSON.`);
  }
  if (!value || typeof value !== "object") {
    throw new Error(`Credentials document ${file} is invalid.`);
  }
  const document = value as Partial<CredentialDocument>;
  if (document.version !== DOCUMENT_VERSION) {
    throw new Error(`Credentials document ${file} has an unsupported version.`);
  }
  const refs: Record<string, string> = {};
  if (document.refs && typeof document.refs === "object") {
    for (const [key, ref] of Object.entries(document.refs)) {
      if (typeof ref === "string") refs[key] = ref;
    }
  }
  const records: Record<string, CredentialRecord> = {};
  if (document.records && typeof document.records === "object") {
    for (const [key, record] of Object.entries(document.records)) {
      if (record && typeof record === "object" && typeof (record as { kind?: unknown }).kind === "string") {
        records[key] = record as CredentialRecord;
      }
    }
  }
  return { refs, records };
}

async function writeDocument(file: string, snapshot: CredentialSnapshot): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUuid()}.tmp`;
  const document: CredentialDocument = {
    version: DOCUMENT_VERSION,
    refs: snapshot.refs,
    records: snapshot.records,
  };
  try {
    await fs.writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    if (process.platform !== "win32") await fs.chmod(temporary, 0o600);
    let lastError: unknown;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await fs.rename(temporary, file);
        return;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY" && code !== "EEXIST") break;
        await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Could not replace credentials document.");
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

export interface LocalCredentialStoreOptions {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  writable?: boolean;
}

export class LocalCredentialStore extends CredentialStore {
  constructor(ctx: Context, options: LocalCredentialStoreOptions = {}) {
    const file = path.resolve(options.filePath ?? path.join(defaultDirectory(), CREDENTIALS_FILENAME));
    super(ctx, {
      env: options.env,
      writable: options.writable,
      load: () => readDocument(file),
      save: (snapshot) => writeDocument(file, snapshot),
    });
  }
}
