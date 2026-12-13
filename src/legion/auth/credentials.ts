import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import {
  credentialRef,
  parseCredentialKey,
  type CredentialInfo,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRecordEntry,
  type CredentialRef,
  type CredentialSnapshot,
  type CredentialStoreOptions,
  type ResolvedCredential,
} from "./types.js";

export class CredentialStore extends Service {
  static provide = "credentials";

  private readonly refs = new Map<string, string>();
  private readonly records = new Map<string, CredentialRecord>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly writable: boolean;
  private readonly loadState: (() => Promise<CredentialSnapshot | undefined>) | undefined;
  private readonly saveState: ((snapshot: CredentialSnapshot) => Promise<void>) | undefined;
  private loaded = false;
  private loading: Promise<void> | undefined;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(ctx: Context, options: CredentialStoreOptions = {}) {
    super(ctx);
    this.env = options.env ?? process.env;
    this.writable = options.writable ?? true;
    this.loadState = options.load;
    this.saveState = options.save;
  }

  async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    await this.ensureLoaded();
    const stored = this.refs.get(ref);
    if (stored) return { value: stored, source: "store" };
    const ambient = this.env[ref];
    if (ambient) return { value: ambient, source: "env" };
    return undefined;
  }

  async resolveApiKey(key: CredentialKey): Promise<string | undefined> {
    await this.ensureLoaded();
    const record = this.records.get(key);
    if (!record || record.kind !== "api-key") return undefined;
    if (record.key) return record.key;
    for (const name of record.env ?? []) {
      const value = this.env[name];
      if (value) return value;
    }
    return undefined;
  }

  async resolveAccessToken(key: CredentialKey, now = Date.now()): Promise<string | undefined> {
    await this.ensureLoaded();
    const record = this.records.get(key);
    if (!record) return undefined;
    if (record.kind === "api-key") return this.resolveApiKey(key);
    if (record.expiresAt !== undefined && record.expiresAt <= now) return undefined;
    return record.accessToken;
  }

  async describe(ref: CredentialRef): Promise<CredentialInfo> {
    const resolved = await this.resolve(ref);
    return { configured: Boolean(resolved), writable: this.writable };
  }

  async set(ref: CredentialRef, value: string): Promise<void> {
    this.assertWritable();
    await this.ensureLoaded();
    const checked = credentialRef(ref);
    if (!value) {
      this.refs.delete(checked);
      await this.persist();
      return;
    }
    this.refs.set(checked, value);
    await this.persist();
  }

  async unset(ref: CredentialRef): Promise<void> {
    this.assertWritable();
    await this.ensureLoaded();
    this.refs.delete(ref);
    await this.persist();
  }

  async getRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    await this.ensureLoaded();
    const record = this.records.get(key);
    return record ? structuredClone(record) : undefined;
  }

  async describeRecord(key: CredentialKey): Promise<CredentialInfo> {
    await this.ensureLoaded();
    const record = this.records.get(key);
    return {
      configured: record !== undefined,
      ...(record === undefined ? {} : { kind: record.kind }),
      writable: this.writable,
    };
  }

  async modifyRecord(
    key: CredentialKey,
    modify: (current: CredentialRecord | undefined) => CredentialRecord,
  ): Promise<CredentialRecord> {
    this.assertWritable();
    await this.ensureLoaded();
    const checked = parseCredentialKey(key);
    const next = modify(this.records.get(checked));
    this.records.set(checked, structuredClone(next));
    await this.persist();
    return structuredClone(next);
  }

  async setRecord(key: CredentialKey, record: CredentialRecord): Promise<void> {
    this.assertWritable();
    await this.ensureLoaded();
    this.records.set(parseCredentialKey(key), structuredClone(record));
    await this.persist();
  }

  async deleteRecord(key: CredentialKey): Promise<void> {
    this.assertWritable();
    await this.ensureLoaded();
    this.records.delete(key);
    await this.persist();
  }

  async listRecords(): Promise<CredentialRecordEntry[]> {
    await this.ensureLoaded();
    return [...this.records.entries()].map(([key, record]) => ({
      key: key as CredentialKey,
      kind: record.kind,
    }));
  }

  private assertWritable(): void {
    if (!this.writable) throw new Error("Credential store is read-only.");
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadState) {
      this.loaded = true;
      return;
    }
    if (!this.loading) {
      this.loading = (async () => {
        const snapshot = await this.loadState?.();
        if (snapshot) {
          for (const [ref, value] of Object.entries(snapshot.refs)) this.refs.set(ref, value);
          for (const [key, record] of Object.entries(snapshot.records)) this.records.set(key, record);
        }
        this.loaded = true;
      })();
    }
    await this.loading;
  }

  private persist(): Promise<void> {
    if (!this.saveState) return Promise.resolve();
    const snapshot: CredentialSnapshot = {
      refs: Object.fromEntries(this.refs),
      records: structuredClone(Object.fromEntries(this.records)),
    };
    const previous = this.writeQueue;
    this.writeQueue = previous.catch(() => {}).then(() => this.saveState?.(snapshot) ?? Promise.resolve());
    return this.writeQueue;
  }
}
