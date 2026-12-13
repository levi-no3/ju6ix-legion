/**
 * Session controller: lifecycle, cold reads, forks, and message history.
 *
 * @module legion/api/session-controller
 */

import { asSessionId } from "../kernel/brand.js";
import type { Session } from "../session/session.js";
import type { SessionStore } from "../session/store.js";
import { apiNotFound } from "./errors.js";
import { bodyObject, optionalInteger, optionalString } from "./helpers.js";
import type { ApiContribution, ApiRoute } from "./types.js";

export interface SessionControllerOptions {
  sessions: SessionStore;
}

/**
 * Plain controller over an existing {@link SessionStore}.
 */
export class SessionController {
  private readonly sessions: SessionStore;

  constructor(options: SessionControllerOptions) {
    this.sessions = options.sessions;
  }

  contribution(): ApiContribution {
    return { routes: this.routes() };
  }

  routes(): ApiRoute[] {
    return [
      {
        method: "GET",
        path: "/api/sessions",
        access: { action: "session/list" },
        handler: () => this.list(),
      },
      {
        method: "POST",
        path: "/api/sessions",
        access: { action: "session/create" },
        handler: (context) => this.create(context.body),
      },
      {
        method: "GET",
        path: "/api/sessions/:sessionId",
        access: {
          action: "session/read",
          resources: (context) => [
            { kind: "session", id: context.params.sessionId },
          ],
        },
        handler: (context) => this.snapshot(context.params.sessionId),
      },
      {
        method: "GET",
        path: "/api/sessions/:sessionId/messages",
        access: {
          action: "session/read",
          resources: (context) => [
            { kind: "session", id: context.params.sessionId },
          ],
        },
        handler: async (context) => {
          const session = await this.require(context.params.sessionId);
          return { messages: session.messages() };
        },
      },
      {
        method: "POST",
        path: "/api/sessions/:sessionId/fork",
        access: {
          action: "session/fork",
          resources: (context) => [
            { kind: "session", id: context.params.sessionId },
          ],
        },
        handler: async (context) => {
          const source = await this.require(context.params.sessionId);
          const body = bodyObject(context.body);
          const forked = await this.sessions.fork(source, {
            ...optionalInteger(body, "atSeq") === undefined
              ? {}
              : { atSeq: optionalInteger(body, "atSeq") },
            ...optionalString(body, "title") === undefined
              ? {}
              : { title: optionalString(body, "title") },
            ...optionalString(body, "id") === undefined
              ? {}
              : { id: asSessionId(optionalString(body, "id") as string) },
          });
          return forked.snapshot();
        },
      },
      {
        method: "DELETE",
        path: "/api/sessions/:sessionId",
        access: {
          action: "session/delete",
          resources: (context) => [
            { kind: "session", id: context.params.sessionId },
          ],
        },
        handler: async (context) => {
          const session = await this.require(context.params.sessionId);
          await this.sessions.delete(session.id);
          return { deleted: true, id: session.id };
        },
      },
    ];
  }

  private list(): { sessions: unknown[] } {
    return {
      sessions: this.sessions.list().map((header) => {
        const live = this.sessions.get(header.id);
        return {
          ...header,
          ...(live === undefined
            ? {}
            : {
                eventCount: live.snapshot().events.length,
                messageCount: live.messages().length,
              }),
        };
      }),
    };
  }

  private async create(raw: unknown): Promise<unknown> {
    const body = bodyObject(raw);
    const cwd = optionalString(body, "cwd");
    const title = optionalString(body, "title");
    const session = await this.sessions.create({
      ...(cwd === undefined ? {} : { cwd }),
      ...(title === undefined ? {} : { title }),
    });
    return session.snapshot();
  }

  private async snapshot(id: string): Promise<unknown> {
    const session = await this.require(id);
    return session.snapshot();
  }

  private async require(id: string): Promise<Session> {
    const sessionId = asSessionId(id);
    const live = this.sessions.get(sessionId);
    if (live !== undefined) return live;
    try {
      return await this.sessions.load(sessionId);
    } catch (error) {
      throw apiNotFound(`Session "${id}" was not found.`, "SESSION_NOT_FOUND");
    }
  }
}
