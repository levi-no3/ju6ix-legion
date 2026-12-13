import type { SubagentInfo, Tool } from "../types.js";
import {
  asObject,
  capText,
  InputError,
  optionalInt,
  optionalString,
  rawString,
  requiredString,
} from "./input.js";

function formatAgent(agent: SubagentInfo): string {
  const lines = [`${agent.label} [${agent.id}] - ${agent.status}`];
  if (agent.status === "running") {
    lines.push("Still running. Call wait_agents again to collect the result.");
  } else {
    if (agent.reason) {
      const details = [
        `reason: ${agent.reason}`,
        agent.stepsUsed === undefined ? "" : `steps: ${agent.stepsUsed}`,
        agent.lastTool ? `last tool: ${agent.lastTool}` : "",
      ].filter(Boolean);
      lines.push(`[${details.join("; ")}]`);
    }
    if (agent.result) lines.push(agent.result);
    else if (agent.error) lines.push(`Error: ${agent.error}`);
  }
  return capText(lines.join("\n"), 8000);
}

export const spawnAgentTool: Tool = {
  name: "spawn_agent",
  description:
    "Deploy a read-only research subagent in the background. The subagent has its own context and read-only tools (read_file, list_dir, glob, grep, webfetch). Use wait_agents to collect its result. Subagents cannot edit files, run shell commands, or deploy more subagents.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description: "A self-contained task for the subagent. Include exactly what to investigate and what to return.",
      },
      label: {
        type: "string",
        description: "A short name for the subagent, such as Scout or API reviewer.",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "label") || "subagent",
  async execute(input, ctx) {
    if (!ctx.subagents) throw new Error("Subagents are not available in this session.");
    const args = asObject(input);
    const prompt = requiredString(args, "prompt");
    if (prompt.length > 20_000) throw new InputError("Subagent task is too long.");
    const label = optionalString(args, "label");
    const info = ctx.subagents.spawn({ prompt, label });
    return {
      content: `Started subagent ${info.label} (${info.id}). It is running in the background with read-only tools. Call wait_agents with ids ["${info.id}"], or call wait_agents with no ids to wait for all subagents, to collect the result.`,
      summary: `deployed ${info.label}`,
      display: `${info.id}  ${info.label}\n\n${capText(prompt, 800)}`,
    };
  },
};

export const waitAgentsTool: Tool = {
  name: "wait_agents",
  description:
    "Wait for deployed subagents and return their results. Pass ids to wait for specific agents, or omit ids to wait for all known subagents. Times out without stopping the agents; call again to keep waiting.",
  requiresApproval: false,
  parameters: {
    type: "object",
    properties: {
      ids: {
        type: "array",
        items: { type: "string" },
        description: "Optional list of subagent ids to wait for.",
      },
      timeout_ms: {
        type: "integer",
        minimum: 1000,
        maximum: 600000,
        default: 300000,
        description: "Maximum time to wait before returning current statuses.",
      },
    },
    additionalProperties: false,
  },
  preview: () => "wait for subagents",
  async execute(input, ctx) {
    if (!ctx.subagents) throw new Error("Subagents are not available in this session.");
    const args = asObject(input);
    let requested: string[] | undefined;
    if (args.ids !== undefined) {
      if (!Array.isArray(args.ids) || args.ids.some((id) => typeof id !== "string")) {
        throw new InputError('"ids" must be an array of subagent id strings.');
      }
      const values = (args.ids as string[]).map((id) => id.trim()).filter(Boolean);
      if (values.length > 0) requested = values;
    }
    const timeoutMs = optionalInt(args, "timeout_ms", 300_000, 1000, 600_000);
    const known = ctx.subagents.list();
    const knownList = known.length
      ? known.map((agent) => `${agent.label} [${agent.id}] (${agent.status})`).join(", ")
      : "none";

    let ids = requested;
    let correction = "";
    const unresolved: string[] = [];
    if (requested) {
      const resolved: string[] = [];
      for (const value of requested) {
        const byId = known.find((agent) => agent.id === value);
        if (byId) {
          if (!resolved.includes(byId.id)) resolved.push(byId.id);
          continue;
        }
        const byLabel = known.filter(
          (agent) => agent.label.toLowerCase() === value.toLowerCase(),
        );
        if (byLabel.length === 1) {
          if (!resolved.includes(byLabel[0].id)) resolved.push(byLabel[0].id);
          continue;
        }
        unresolved.push(value);
      }
      if (resolved.length === 0) {
        correction = `No subagent matched ${requested.join(", ")}; waiting for all known subagents instead.`;
        ids = undefined;
      } else {
        ids = resolved;
      }
    }

    const agents = await ctx.subagents.wait(ids, timeoutMs, ctx.signal);
    if (ctx.signal.aborted) {
      return {
        content: "Waiting for subagents was interrupted.",
        isError: true,
        summary: "interrupted",
      };
    }
    if (agents.length === 0) {
      return {
        content: requested
          ? `No subagent matched ${requested.join(", ")}. Known subagents: ${knownList}.`
          : "No subagents have been deployed in this session.",
        isError: Boolean(requested),
        summary: "no subagents",
      };
    }

    const running = agents.filter((agent) => agent.status === "running").length;
    const done = agents.length - running;
    const sections = [];
    if (correction) sections.push(correction);
    sections.push(...agents.map(formatAgent));
    if (unresolved.length > 0) {
      sections.push(
        `Unknown subagent references: ${unresolved.join(", ")}. Known subagents: ${knownList}.`,
      );
    }
    return {
      content: capText(sections.join("\n\n"), 50_000),
      summary: `${done} done, ${running} running`,
      display: capText(sections.join("\n\n"), 4000),
    };
  },
};

export const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  spawnAgentTool.name,
  waitAgentsTool.name,
]);
