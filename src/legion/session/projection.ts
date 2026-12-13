import type { SessionEvent } from "./types.js";
import type { Session } from "./session.js";

export interface ProjectionDefinition<State = unknown> {
  key: string;
  init(): State;
  apply(state: State, event: SessionEvent): State;
}

interface RegisteredProjection {
  definition: ProjectionDefinition<unknown>;
  disposed: boolean;
}

export class SessionProjectionRegistry {
  private readonly definitions = new Map<string, RegisteredProjection>();

  register<State>(definition: ProjectionDefinition<State>): () => void {
    if (!definition.key || definition.key.trim() !== definition.key) {
      throw new Error("Projection key must be a non-blank trimmed string");
    }
    if (this.definitions.has(definition.key)) {
      throw new Error(`Projection "${definition.key}" is already registered`);
    }
    const registered: RegisteredProjection = {
      definition: definition as ProjectionDefinition<unknown>,
      disposed: false,
    };
    this.definitions.set(definition.key, registered);
    return () => {
      if (registered.disposed) return;
      registered.disposed = true;
      if (this.definitions.get(definition.key) === registered) {
        this.definitions.delete(definition.key);
      }
    };
  }

  stateOf<State>(session: Session, key: string): State {
    const registered = this.definitions.get(key);
    if (!registered) throw new Error(`Unknown projection "${key}"`);
    let state = registered.definition.init();
    for (const event of session.log.all()) {
      state = registered.definition.apply(state, event);
    }
    return state as State;
  }

  keys(): string[] {
    return [...this.definitions.keys()];
  }
}

export const sessionTitleProjection: ProjectionDefinition<{ title: string }> = {
  key: "sessionTitle",
  init: () => ({ title: "" }),
  apply: (state, event) => {
    if (event.type !== "session/title") return state;
    const title = (event.data as { title?: unknown }).title;
    return typeof title === "string" ? { title } : state;
  },
};

export const sessionEventCountProjection: ProjectionDefinition<number> = {
  key: "sessionEventCount",
  init: () => 0,
  apply: (state) => state + 1,
};
