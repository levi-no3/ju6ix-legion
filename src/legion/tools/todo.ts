import type { TodoItem, TodoStatus } from "../../types.js";
import { asObject, InputError } from "../../tools/input.js";
import type { LegionTool, LegionToolContext } from "./registry.js";

const TODO_EVENT = "todo/update";

function normalizeStatus(value: unknown): TodoStatus | null {
  if (value === "pending" || value === "todo" || value === "not_started") return "pending";
  if (value === "in_progress" || value === "in-progress" || value === "doing" || value === "active") {
    return "in_progress";
  }
  if (value === "completed" || value === "complete" || value === "done") return "completed";
  return null;
}

export function renderTodos(todos: readonly TodoItem[]): string {
  if (todos.length === 0) return "(todo list cleared)";
  return todos
    .map((todo) => {
      const box = todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[~]" : "[ ]";
      return `- ${box} ${todo.content}`;
    })
    .join("\n");
}

export function parseTodos(input: unknown): TodoItem[] {
  const args = asObject(input);
  const rawTodos = args.todos;
  if (!Array.isArray(rawTodos)) throw new InputError('"todos" must be an array');
  if (rawTodos.length > 50) throw new InputError("A plan can contain at most 50 tasks");
  return rawTodos.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new InputError(`todos[${index}] must be an object`);
    }
    const item = raw as Record<string, unknown>;
    if (typeof item.content !== "string" || !item.content.trim()) {
      throw new InputError(`todos[${index}].content must be a non-empty string`);
    }
    const status = normalizeStatus(item.status);
    if (!status) {
      throw new InputError(`todos[${index}].status must be pending, in_progress, or completed`);
    }
    return { content: item.content.trim(), status };
  });
}

export const todoWriteTool: LegionTool = {
  name: "todo_write",
  description:
    "Create or update the task plan for a multi-step task. Pass the complete list each time. Keep at most one task in_progress.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            content: { type: "string", description: "Task description." },
            status: {
              type: "string",
              enum: ["pending", "in_progress", "completed"],
            },
          },
          required: ["content", "status"],
          additionalProperties: false,
        },
      },
    },
    required: ["todos"],
    additionalProperties: false,
  },
  preview: (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return "plan";
    const todos = (input as Record<string, unknown>).todos;
    return Array.isArray(todos) ? `${todos.length} task${todos.length === 1 ? "" : "s"}` : "plan";
  },
  async execute(input, ctx: LegionToolContext) {
    if (!ctx.sessions) throw new Error("This session does not support todo persistence.");
    const todos = parseTodos(input);
    await ctx.sessions.append(ctx.session, TODO_EVENT, { todos });
    const completed = todos.filter((todo) => todo.status === "completed").length;
    const display = renderTodos(todos);
    return {
      content: display,
      summary: `${completed}/${todos.length} tasks complete`,
    };
  },
};
