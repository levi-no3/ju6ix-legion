import type { Context } from "../kernel/context.js";
import { randomUuid } from "../kernel/crypto.js";
import { Service } from "../kernel/service.js";
import type { LegionTool } from "../tools/registry.js";
import { asObject, InputError } from "../../tools/input.js";
import type { AskUserHandler, DeliverableRecord, QuestionInput } from "./types.js";

function parseQuestions(input: unknown): QuestionInput[] {
  const args = asObject(input);
  const raw = args.questions;
  if (!Array.isArray(raw) || raw.length === 0) throw new InputError('"questions" must be a non-empty array.');
  if (raw.length > 10) throw new InputError("At most 10 questions per ask_user call.");
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new InputError(`questions[${index}] must be an object.`);
    const item = entry as Record<string, unknown>;
    if (typeof item.question !== "string" || !item.question.trim()) throw new InputError(`questions[${index}].question is required.`);
    const options = Array.isArray(item.options) ? item.options.filter((o): o is string => typeof o === "string" && Boolean(o.trim())) : undefined;
    return { question: item.question.trim(), options, multiple: Boolean(item.multiple) };
  });
}

export class InteractionService extends Service {
  static provide = "interaction";

  private handler: AskUserHandler | undefined;
  private readonly deliverables: DeliverableRecord[] = [];

  constructor(ctx: Context) {
    super(ctx);
  }

  setHandler(handler: AskUserHandler | undefined): void {
    this.handler = handler;
  }

  hasHandler(): boolean {
    return Boolean(this.handler);
  }

  async ask(question: string, options?: string[]): Promise<string> {
    if (!this.handler) throw new Error("No user interaction handler is available (ask_user is not wired to a UI).");
    const answer = await this.handler(question, options);
    this.ctx.emit("interaction/asked", { question });
    return answer;
  }

  async askMany(questions: QuestionInput[]): Promise<string[]> {
    const answers: string[] = [];
    for (const question of questions) {
      answers.push(await this.ask(question.question, question.options));
    }
    return answers;
  }

  present(input: { title: string; path?: string; content?: string; kind?: string }): DeliverableRecord {
    if (!input.title?.trim()) throw new InputError("Deliverable title is required.");
    const record: DeliverableRecord = {
      id: randomUuid(),
      title: input.title.trim(),
      path: input.path,
      content: input.content,
      kind: input.kind ?? "file",
      createdAt: Date.now(),
    };
    this.deliverables.push(record);
    this.ctx.emit("present/delivered", { id: record.id, title: record.title });
    return { ...record };
  }

  listDeliverables(): DeliverableRecord[] {
    return [...this.deliverables].reverse().map((d) => ({ ...d }));
  }
}

export function createAskUserTool(service: InteractionService): LegionTool {
  return {
    name: "ask_user",
    description: "Ask the user a question and wait for their answer.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              question: { type: "string" },
              options: { type: "array", items: { type: "string" } },
              multiple: { type: "boolean" },
            },
            required: ["question"],
            additionalProperties: false,
          },
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
    async execute(input) {
      const questions = parseQuestions(input);
      const answers = await service.askMany(questions);
      const content = questions.map((q, index) => `Q: ${q.question}\nA: ${answers[index]}`).join("\n\n");
      return { content, summary: answers.join("; ") };
    },
  };
}

export function createPresentTool(service: InteractionService): LegionTool {
  return {
    name: "present",
    description: "Present a deliverable file or content block to the user.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
        kind: { type: "string" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    preview: (input) => {
      if (!input || typeof input !== "object") return "deliverable";
      const title = (input as Record<string, unknown>).title;
      return typeof title === "string" ? title : "deliverable";
    },
    async execute(input) {
      const args = asObject(input);
      if (typeof args.title !== "string") throw new InputError('"title" is required.');
      const record = service.present({
        title: args.title,
        path: typeof args.path === "string" ? args.path : undefined,
        content: typeof args.content === "string" ? args.content : undefined,
        kind: typeof args.kind === "string" ? args.kind : undefined,
      });
      return { content: `Presented: ${record.title}${record.path ? ` (${record.path})` : ""}`, summary: record.title };
    },
  };
}
