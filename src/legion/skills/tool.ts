/**
 * Model-facing progressive-disclosure skill tool.
 *
 * The catalog lists only names and descriptions; the full body is loaded on
 * demand so many installed skills do not consume context up front.
 *
 * @module legion/skills/tool
 */

import type { LegionTool } from "../tools/registry.js";
import {
  asObject,
  capText,
  InputError,
  optionalString,
  requiredString,
} from "../../tools/input.js";
import type { SkillService } from "./service.js";

const MAX_OUTPUT = 120_000;

/** Static guidance for hosts that expose the skill tool. */
export const SKILL_LOADING_GUIDANCE =
  "Skills are installed capabilities described by SKILL.md files. " +
  "Use the skill tool with action \"list\" to see available skills, then action \"load\" " +
  "with a skill name when its description matches the task. Load only the skills you need; " +
  "follow the loaded instructions and prefer them over generic assumptions. " +
  "Top-level skill directories may use any name, and a loaded skill can itself mention another skill.";

/** Built-in Office skill body shipped with Legion. */
export const OFFICE_SKILL = {
  name: "office",
  description: "Read and create DOCX, XLSX, and text office documents with the document tool.",
  body:
    "# Office documents\n\n" +
    "Use the `document` tool for office files. It reads DOCX, XLSX, PPTX, ODT, ODS, ODP, text, Markdown, CSV, and JSON without LibreOffice, " +
    "and creates DOCX, XLSX, text, Markdown, CSV, and JSON.\n\n" +
    "1. Call `document` with action `info` to confirm the format and size.\n" +
    "2. Call action `read` to extract text or worksheet rows; use `sheet` to select one worksheet.\n" +
    "3. Call action `create` to write a new document. XLSX creation takes a `sheets` array.\n\n" +
    "Extraction is text-first: styling, images, formulas, and embedded objects are not preserved. " +
    "For PDFs or binary Office formats, ask the user for a modern OOXML copy or convert it externally.",
} as const;

export function createSkillTool(service: SkillService, defaultCwd?: string): LegionTool {
  return {
    name: "skill",
    description:
      "List installed skills, load a skill's full instructions, or create a new SKILL.md. " +
      "Load a skill only when its description matches the current task.",
    requiresApproval: false,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["list", "load", "show", "create", "save"],
          required: true,
          description: "Operation to perform.",
        },
        name: {
          type: "string",
          description: "Skill name for load or create.",
        },
        description: {
          type: "string",
          description: "One-line description for create.",
        },
        body: {
          type: "string",
          description: "Markdown instructions for create.",
        },
        directory: {
          type: "string",
          description: "Destination directory for create; defaults to the first skill directory.",
        },
      },
    },
    approval(input) {
      const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
      return record.action === "create" || record.action === "save"
        ? { required: true, reason: "The skill tool writes a SKILL.md file." }
        : { required: false };
    },
    async execute(input, ctx) {
      const args = asObject(input);
      const action = requiredString(args, "action");
      const cwd = ctx.cwd ?? defaultCwd;
      if (action === "list") {
        const index = await service.load(cwd);
        if (index.skills.length === 0) {
          return {
            content: `No skills installed.\nDirectories: ${index.directories.join(", ") || "(none)"}`,
            summary: "0 skill(s)",
          };
        }
        const lines = [
          `Skills (${index.skills.length}):`,
          ...index.skills.map((skill) => `- ${skill.name}: ${skill.description}`),
          "",
          `Directories: ${index.directories.join(", ")}`,
        ];
        return {
          content: capText(lines.join("\n"), MAX_OUTPUT),
          summary: `${index.skills.length} skill(s)`,
        };
      }
      if (action === "load" || action === "show") {
        const name = requiredString(args, "name");
        const skill = await service.get(name, cwd);
        if (skill === undefined) {
          const index = await service.load(cwd);
          throw new InputError(
            `Unknown skill "${name}". Available skills: ${index.skills.map((entry) => entry.name).join(", ") || "(none)"}`,
          );
        }
        const body = `# ${skill.name}\n${skill.description}\n\n${skill.body}`;
        return { content: capText(body, MAX_OUTPUT), summary: `Skill: ${skill.name}` };
      }
      if (action === "create" || action === "save") {
        const name = requiredString(args, "name");
        const description = optionalString(args, "description") ?? "";
        const body = requiredString(args, "body");
        const directory = optionalString(args, "directory");
        const saved = await service.save(name, description, body, directory);
        return {
          content: `Created skill "${saved.name}" at ${saved.path}\n${saved.description}`,
          summary: `Saved skill: ${saved.name}`,
        };
      }
      throw new InputError(`unknown skill action "${action}"`);
    },
  };
}
