import type { ToolSchema } from "../llm/types.js";

export interface PromptContext {
  cwd: string;
  provider: string;
  model: string;
  tools: ToolSchema[];
  approvalMode: "ask" | "yolo";
  allowDestructive: boolean;
  subagents: boolean;
}

export interface PromptSection {
  key: string;
  render(context: PromptContext): string;
}

interface RegisteredSection {
  section: PromptSection;
  disposed: boolean;
}

export class PromptComposer {
  private readonly sections = new Map<string, RegisteredSection>();

  register(section: PromptSection | readonly PromptSection[]): () => void {
    const values = Array.isArray(section) ? section : [section];
    for (const value of values) {
      if (!value.key || value.key.trim() !== value.key) {
        throw new Error("Prompt section key must be a non-blank trimmed string.");
      }
      if (this.sections.has(value.key)) {
        throw new Error(`Prompt section "${value.key}" is already registered.`);
      }
    }
    const registered = values.map((value) => {
      const entry: RegisteredSection = { section: value, disposed: false };
      this.sections.set(value.key, entry);
      return entry;
    });
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const entry of registered) {
        entry.disposed = true;
        if (this.sections.get(entry.section.key) === entry) this.sections.delete(entry.section.key);
      }
    };
  }

  render(context: PromptContext): string {
    const parts: string[] = [];
    for (const entry of this.sections.values()) {
      if (entry.disposed) continue;
      const text = entry.section.render(context).trim();
      if (text) parts.push(text);
    }
    return parts.join("\n\n");
  }

  keys(): string[] {
    return [...this.sections.keys()];
  }
}

function approvalText(context: PromptContext): string {
  if (context.approvalMode === "yolo" && context.allowDestructive) {
    return "Approval mode is yolo with destructive commands enabled. No human review is in the loop; be conservative and state destructive intent explicitly before acting.";
  }
  if (context.approvalMode === "yolo") {
    return "Approval mode is yolo for non-destructive actions. Destructive commands still require typed confirmation; state destructive intent explicitly before acting.";
  }
  return "File writes and shell commands require approval. Destructive commands require typed confirmation. Never try to bypass a denied call.";
}

export function createDefaultPromptComposer(): PromptComposer {
  const composer = new PromptComposer();
  composer.register([
    {
      key: "identity",
      render: () =>
        "You are Ju6ix Legion, a capable terminal coding agent. Work carefully, inspect before editing, and verify your changes.",
    },
    {
      key: "environment",
      render: (context) =>
        [
          "## Environment",
          `- Working directory: ${context.cwd}`,
          `- Platform: ${process.platform}`,
          `- Provider: ${context.provider}`,
          `- Model: ${context.model}`,
          `- Approval mode: ${context.approvalMode}`,
        ].join("\n"),
    },
    {
      key: "tools",
      render: (context) => {
        if (context.tools.length === 0) return "";
        const lines = context.tools.map(
          (tool) => `- ${tool.name}: ${tool.description.replace(/\s+/g, " ").slice(0, 220)}`,
        );
        return ["## Tools", ...lines].join("\n");
      },
    },
    {
      key: "approval",
      render: (context) => `## Approval\n${approvalText(context)}`,
    },
    {
      key: "workflow",
      render: (context) =>
        [
          "## Workflow",
          "- Read relevant files before editing.",
          "- Keep changes focused and run the project's verification commands.",
          "- Use the todo plan for multi-step work.",
          context.subagents
            ? "- Use read-only subagents for broad independent research when useful."
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
    },
  ]);
  return composer;
}
