/**
 * Model-facing `run_code` tool backed by the PTC runtime.
 *
 * The program receives a `tools` namespace whose members mirror the registered
 * tool names, so one program can orchestrate many calls. The tool itself is
 * excluded from the namespace to prevent recursion.
 *
 * @module legion/ptc/tool
 */

import type { LegionTool, LegionToolContext, ToolRegistry } from "../tools/registry.js";
import { asObject, InputError, optionalInt, requiredString } from "../../tools/input.js";
import type { PtcBindingNamespace } from "./types.js";
import type { PtcRuntime } from "./runtime.js";

const MAX_RENDERED = 120_000;

export function createRunCodeTool(runtime: PtcRuntime, registry: ToolRegistry): LegionTool {
  return {
    name: "run_code",
    description:
      "Run a JavaScript async function body that can call tools through `tools.<name>(args)`. " +
      "Use console.log to emit text; return a JSON value for the final result. " +
      "Prefer this for multi-step tool orchestration where intermediate results should not enter context.",
    requiresApproval: true,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        program: {
          type: "string",
          required: true,
          description:
            "Async function body. Every tool is `await tools.name(args)`; e.g. const r = await tools.glob({ pattern: \"**/*.ts\" }); return r.",
        },
        timeout_ms: {
          type: "integer",
          description: "Execution budget in milliseconds; defaults to 30000.",
        },
      },
    },
    async execute(input, ctx: LegionToolContext) {
      const args = asObject(input);
      const program = requiredString(args, "program");
      const timeoutMs = optionalInt(args, "timeout_ms", 30_000, 1, 600_000);
      const excluded = new Set(["run_code"]);
      const functions: Record<string, (callArgs: unknown) => Promise<unknown>> = Object.create(null);
      for (const tool of registry.list()) {
        if (excluded.has(tool.name)) continue;
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(tool.name)) continue;
        functions[tool.name] = async (callArgs: unknown) => {
          const result = await registry.execute(tool.name, callArgs ?? {}, ctx);
          return result.isError
            ? { isError: true, content: result.content }
            : parseToolContent(result.content);
        };
      }
      const binding: PtcBindingNamespace = {
        global: "tools",
        functions,
        errorClass: { name: "ToolCallError", memberNameProperty: "toolName" },
      };
      const result = await runtime.run({
        program,
        bindings: [binding],
        timeoutMs,
        signal: ctx.signal,
        cwd: ctx.cwd,
      });
      let content = result.output.map((fragment) => fragment.text).join("");
      if (result.outputTruncated) content += "\n... [program output truncated]";
      if (result.error !== undefined) {
        content += `${content.length > 0 ? "\n" : ""}Program failed (${result.error.kind}): ${result.error.message}`;
        return { content, isError: true };
      }
      if (result.value !== undefined) {
        content += `${content.length > 0 ? "\n" : ""}=> ${JSON.stringify(result.value)}`;
      }
      return { content: content.length === 0 ? "(no output)" : content.slice(0, MAX_RENDERED) };
    },
  };
}

function parseToolContent(content: string): unknown {
  const trimmed = content.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // Plain tool text is a valid return value.
    }
  }
  return content;
}
