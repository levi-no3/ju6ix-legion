import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUuid } from "../kernel/crypto.js";
import type { SessionId } from "../kernel/brand.js";
import { SESSION_FORMAT_VERSION, asSessionSeq, isSessionEvent } from "./types.js";
import type { SessionEvent, SessionHeader } from "./types.js";

export interface LoadedJournal {
  header: SessionHeader;
  events: SessionEvent[];
}

function assertSessionFileId(id: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) {
    throw new Error(`Invalid session id for persistence: ${JSON.stringify(id)}`);
  }
}

function parseHeader(value: unknown, id: string): SessionHeader {
  if (!value || typeof value !== "object") throw new Error(`Session ${id} has an invalid header.`);
  const header = value as Record<string, unknown>;
  if (header.version !== SESSION_FORMAT_VERSION) {
    throw new Error(`Session ${id} uses unsupported format version ${String(header.version)}.`);
  }
  if (header.id !== id) throw new Error(`Session ${id} header id does not match its filename.`);
  if (typeof header.createdAt !== "number" || !Number.isFinite(header.createdAt)) {
    throw new Error(`Session ${id} has an invalid creation time.`);
  }
  return {
    version: SESSION_FORMAT_VERSION,
    id: header.id as SessionId,
    createdAt: header.createdAt,
    ...(typeof header.cwd === "string" ? { cwd: header.cwd } : {}),
    ...(typeof header.title === "string" ? { title: header.title } : {}),
    ...(typeof header.parentSession === "string"
      ? { parentSession: header.parentSession as SessionId }
      : {}),
    ...(header.isSeeded === true ? { isSeeded: true } : {}),
  };
}

export class SessionJournal {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly directory: string) {}

  headerPath(id: SessionId): string {
    assertSessionFileId(id);
    return path.join(this.directory, `${id}.header.json`);
  }

  eventsPath(id: SessionId): string {
    assertSessionFileId(id);
    return path.join(this.directory, `${id}.events.jsonl`);
  }

  private enqueue<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, tail);
    void tail.then(() => {
      if (this.queues.get(id) === tail) this.queues.delete(id);
    });
    return current;
  }

  async create(header: SessionHeader, seed: readonly import("./types.js").SessionEvent[] = []): Promise<void> {
    assertSessionFileId(header.id);
    await fs.mkdir(this.directory, { recursive: true });
    await this.enqueue(header.id, async () => {
      const temporary = `${this.headerPath(header.id)}.${randomUuid()}.tmp`;
      await fs.writeFile(temporary, `${JSON.stringify(header, null, 2)}\n`, "utf8");
      await fs.rename(temporary, this.headerPath(header.id));
      await fs.writeFile(
        this.eventsPath(header.id),
        seed.map((event) => `${JSON.stringify(event)}\n`).join(""),
        "utf8",
      );
    });
  }

  append(id: SessionId, event: SessionEvent): Promise<void> {
    return this.enqueue(id, () =>
      fs.appendFile(this.eventsPath(id), `${JSON.stringify(event)}\n`, "utf8"),
    );
  }

  async appendMany(id: SessionId, events: readonly SessionEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.enqueue(id, () =>
      fs.appendFile(
        this.eventsPath(id),
        events.map((event) => `${JSON.stringify(event)}\n`).join(""),
        "utf8",
      ),
    );
  }

  async load(id: SessionId): Promise<LoadedJournal> {
    assertSessionFileId(id);
    const headerText = await fs.readFile(this.headerPath(id), "utf8");
    const header = parseHeader(JSON.parse(headerText), id);
    let eventsText = "";
    try {
      eventsText = await fs.readFile(this.eventsPath(id), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const events: SessionEvent[] = [];
    for (const line of eventsText.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as unknown;
      if (!isSessionEvent(event)) throw new Error(`Session ${id} contains an invalid event.`);
      if (event.seq !== events.length) {
        throw new Error(`Session ${id} event sequence is not contiguous at ${event.seq}.`);
      }
      asSessionSeq(event.seq);
      events.push(event);
    }
    return { header, events };
  }

  async list(): Promise<SessionHeader[]> {
    await fs.mkdir(this.directory, { recursive: true });
    const names = await fs.readdir(this.directory);
    const headers: SessionHeader[] = [];
    for (const name of names) {
      if (!name.endsWith(".header.json")) continue;
      const id = name.slice(0, -".header.json".length) as SessionId;
      try {
        const text = await fs.readFile(path.join(this.directory, name), "utf8");
        headers.push(parseHeader(JSON.parse(text), id));
      } catch {
        // A broken session is omitted from the listing rather than blocking it.
      }
    }
    return headers.sort((left, right) => right.createdAt - left.createdAt);
  }

  async delete(id: SessionId): Promise<void> {
    await this.enqueue(id, async () => {
      await fs.rm(this.headerPath(id), { force: true });
      await fs.rm(this.eventsPath(id), { force: true });
    });
  }

  async flush(): Promise<void> {
    await Promise.all([...this.queues.values()]);
  }
}
