import { asSessionId, type SessionId } from "../kernel/brand.js";
import { randomUuid } from "../kernel/crypto.js";
import { SessionJournal } from "./journal.js";
import { SessionLog } from "./log.js";
import { Session } from "./session.js";
import { migrateSessionSnapshot } from "./migrations.js";
import {
  SessionProjectionRegistry,
  sessionEventCountProjection,
  sessionTitleProjection,
} from "./projection.js";
import {
  SESSION_FORMAT_VERSION,
  type SessionCreatedOptions,
  type SessionEvent,
  type SessionHeader,
} from "./types.js";

export interface SessionStoreOptions {
  directory?: string;
  projections?: SessionProjectionRegistry;
}

export class SessionStore {
  private readonly sessions = new Map<SessionId, Session>();
  private readonly journal: SessionJournal | undefined;
  readonly projections: SessionProjectionRegistry;

  constructor(options: SessionStoreOptions = {}) {
    this.journal = options.directory ? new SessionJournal(options.directory) : undefined;
    this.projections = options.projections ?? new SessionProjectionRegistry();
    if (!options.projections) {
      this.projections.register(sessionTitleProjection);
      this.projections.register(sessionEventCountProjection);
    }
  }

  async create(options: SessionCreatedOptions = {}): Promise<Session> {
    const id = options.id ?? asSessionId(randomUuid());
    if (this.sessions.has(id)) throw new Error(`Session "${id}" already exists.`);
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: options.now ?? Date.now(),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
      ...(options.isSeeded === undefined ? {} : { isSeeded: options.isSeeded }),
    };
    if (this.journal) await this.journal.create(header);
    const session = new Session({ header, log: new SessionLog() });
    this.sessions.set(id, session);
    return session;
  }

  async importSession(header: SessionHeader, events: readonly SessionEvent[]): Promise<Session> {
    if (header.version !== SESSION_FORMAT_VERSION) {
      throw new Error(`Unsupported session version ${header.version}.`);
    }
    if (this.sessions.has(header.id)) throw new Error(`Session "${header.id}" already exists.`);
    const log = new SessionLog(events);
    if (this.journal) await this.journal.create(header, log.all());
    const session = new Session({ header, log });
    this.sessions.set(header.id, session);
    return session;
  }

  async importSnapshot(raw: unknown): Promise<Session> {
    const migrated = migrateSessionSnapshot(raw);
    return this.importSession(migrated.header, migrated.events);
  }

  async fork(
    source: Session,
    options: { atSeq?: number; id?: SessionId; title?: string; now?: number } = {},
  ): Promise<Session> {
    const atSeq = options.atSeq ?? source.seq;
    if (!Number.isSafeInteger(atSeq) || atSeq < 0 || atSeq > source.seq) {
      throw new Error(`Fork cut ${atSeq} is outside the source log.`);
    }
    const seed = source.log.slice(0, atSeq);
    const id = options.id ?? asSessionId(randomUuid());
    if (this.sessions.has(id)) throw new Error(`Session "${id}" already exists.`);
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: options.now ?? Date.now(),
      ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
      ...(options.title === undefined ? {} : { title: options.title }),
      parentSession: source.id,
      isSeeded: true,
    };
    if (this.journal) await this.journal.create(header, seed);
    const session = new Session({ header, log: new SessionLog(seed) });
    this.sessions.set(id, session);
    return session;
  }

  get(id: SessionId): Session | undefined {
    return this.sessions.get(id);
  }

  list(): SessionHeader[] {
    return [...this.sessions.values()]
      .map((session) => session.header)
      .sort((left, right) => right.createdAt - left.createdAt);
  }

  async load(id: SessionId): Promise<Session> {
    const cached = this.sessions.get(id);
    if (cached) return cached;
    if (!this.journal) throw new Error(`Session "${id}" is not in the in-memory store.`);
    const loaded = await this.journal.load(id);
    const session = new Session({
      header: loaded.header,
      log: new SessionLog(loaded.events),
    });
    this.sessions.set(id, session);
    return session;
  }

  async append<T>(session: Session, type: string, data: T, time?: number): Promise<SessionEvent<T>> {
    if (this.sessions.get(session.id) !== session) {
      throw new Error(`Session "${session.id}" is not owned by this store.`);
    }
    const event = session.append(type, data, time);
    if (this.journal) await this.journal.append(session.id, event);
    return event;
  }

  async flush(): Promise<void> {
    await this.journal?.flush();
  }

  async delete(id: SessionId): Promise<void> {
    this.sessions.delete(id);
    await this.journal?.delete(id);
  }

  projection<State>(session: Session, key: string): State {
    return this.projections.stateOf<State>(session, key);
  }
}
