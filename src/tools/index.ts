import type { Tool, ToolSchema } from "../types.js";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.js";
import { globTool, grepTool } from "./search.js";
import { shellTool } from "./shell.js";
import { spawnAgentTool, waitAgentsTool } from "./subagents.js";
import { todoWriteTool } from "./todo.js";
import { webFetchTool } from "./web.js";

export const TOOLS: Tool[] = [
  readFileTool,
  editFileTool,
  writeFileTool,
  listDirTool,
  globTool,
  grepTool,
  shellTool,
  webFetchTool,
  todoWriteTool,
  spawnAgentTool,
  waitAgentsTool,
];

const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));

export function getTool(name: string): Tool | undefined {
  return byName.get(name);
}

export function toolSchemas(): ToolSchema[] {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}
