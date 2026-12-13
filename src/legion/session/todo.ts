import type { TodoItem } from "../../types.js";
import type { ProjectionDefinition } from "./projection.js";

export const TODO_EVENT = "todo/update";

export interface TodoProjectionState {
  todos: TodoItem[];
}

export const todoProjection: ProjectionDefinition<TodoProjectionState> = {
  key: "todos",
  init: () => ({ todos: [] }),
  apply: (state, event) => {
    if (event.type !== TODO_EVENT) return state;
    const todos = (event.data as { todos?: unknown }).todos;
    return Array.isArray(todos) ? { todos: todos as TodoItem[] } : state;
  },
};
