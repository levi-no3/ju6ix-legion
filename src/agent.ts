import { clampMaxTokens, maxStepsForEffort, type Settings } from "./config.js";
import { prepareContext } from "./context.js";
import { buildSystemPrompt } from "./prompt.js";
import { describeError } from "./providers/http.js";
import { spillToolOutput, toolOutputDir } from "./sessions.js";
import { capText } from "./tools/input.js";
import { TOOLS } from "./tools/index.js";
import { SUBAGENT_TOOL_NAMES } from "./tools/subagents.js";
import type {
  ApprovalDecision,
  ImageAttachment,
  Message,
  Provider,
  ProviderResult,
  SessionData,
  SubagentService,
  Tool,
  ToolApproval,
  ToolCall,
  ToolContext,
  ToolResult,
  Ui,
} from "./types.js";

export interface AgentRuntime {
  settings: Settings;
  provider: Provider;
  ui: Ui;
  cwd: string;
  signal: AbortSignal;
  approvedTools: Set<string>;
  saveSession: () => Promise<void>;
  allowedTools?: ReadonlySet<string>;
  systemPrompt?: string;
  subagents?: SubagentService;
}

function sessionTitle(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine || "Untitled session";
}

function parseToolArguments(
  raw: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; message: string } {
  let text = raw.trim();
  if (!text) return { ok: true, value: {} };
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  }
  try {
    let parsed: unknown = JSON.parse(text);
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, message: "tool arguments must be a JSON object" };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `invalid JSON: ${message}` };
  }
}

function toolPreview(tool: Tool, input: Record<string, unknown>, fallback: string): string {
  if (!tool.preview) return fallback;
  try {
    const preview = tool.preview(input).replace(/\s+/g, " ").trim();
    return preview || fallback;
  } catch {
    return fallback;
  }
}

async function persist(runtime: AgentRuntime): Promise<void> {
  try {
    await runtime.saveSession();
  } catch (error) {
    runtime.ui.error(`Could not save the session: ${describeError(error)}`);
  }
}

async function executeToolCall(
  call: ToolCall,
  session: SessionData,
  runtime: AgentRuntime,
  tools: Tool[],
): Promise<void> {
  const tool = tools.find((candidate) => candidate.name === call.name);
  if (!tool) {
    runtime.ui.toolStart(call.name || "unknown", "(unknown tool)");
    const result: ToolResult = {
      content: `Unknown tool "${call.name}". Available tools: ${tools.map((candidate) => candidate.name).join(", ")}.`,
      isError: true,
      summary: "unknown tool",
    };
    runtime.ui.toolResult(call.name || "unknown", result, 0);
    session.messages.push({
      role: "tool",
      toolCallId: call.id,
      name: call.name,
      content: result.content,
      isError: true,
    });
    await persist(runtime);
    return;
  }

  const parsed = parseToolArguments(call.arguments);
  const preview = toolPreview(tool, parsed.ok ? parsed.value : {}, tool.name);
  runtime.ui.toolStart(tool.name, preview);

  if (!parsed.ok) {
    const result: ToolResult = {
      content: `Could not run ${tool.name}: ${parsed.message}. Pass a valid JSON object as the arguments.`,
      isError: true,
      summary: "invalid arguments",
    };
    runtime.ui.toolResult(tool.name, result, 0);
    session.messages.push({
      role: "tool",
      toolCallId: call.id,
      name: call.name,
      content: result.content,
      isError: true,
    });
    await persist(runtime);
    return;
  }

  if (runtime.signal.aborted) {
    const result: ToolResult = {
      content: "Tool execution was interrupted by the user.",
      isError: true,
      summary: "interrupted",
    };
    runtime.ui.toolResult(tool.name, result, 0);
    session.messages.push({
      role: "tool",
      toolCallId: call.id,
      name: call.name,
      content: result.content,
      isError: true,
    });
    await persist(runtime);
    return;
  }

  let details = preview;
  if (tool.approvalDetails) {
    try {
      details = tool.approvalDetails(parsed.value).trim() || preview;
    } catch {
      details = preview;
    }
  }

  const toolCtx: ToolContext = {
    cwd: runtime.cwd,
    session,
    signal: runtime.signal,
    allowOutsideRoots: [...runtime.settings.allowOutsideRoots, toolOutputDir(session.id)],
    allowEntirePc: runtime.settings.allowEntirePc,
    allowLocalFetch: runtime.settings.allowLocalFetch,
    subagents: runtime.subagents,
  };
  let assessment: ToolApproval = {
    required: Boolean(tool.requiresApproval),
    scope: tool.name,
    scopeLabel: tool.name,
  };
  if (tool.approval) {
    try {
      assessment = await tool.approval(parsed.value, toolCtx);
    } catch (error) {
      assessment = {
        required: true,
        force: true,
        reason: `Approval check failed: ${describeError(error)}`,
        scope: tool.name,
        scopeLabel: tool.name,
      };
    }
  }
  const destructive = Boolean(assessment.destructive);
  const destructiveGuard = destructive && !runtime.settings.approval.allowDestructive;
  const bypassYolo = Boolean(assessment.force) && !(destructive && runtime.settings.approval.allowDestructive);
  const scope = assessment.scope ?? tool.name;
  const approvalKey = `${tool.name}:${scope}`;
  const granted = runtime.approvedTools.has(approvalKey);
  const needsPrompt =
    assessment.required &&
    (destructiveGuard || !granted) &&
    (destructiveGuard || bypassYolo || runtime.settings.approval.mode !== "yolo");

  let decision: ApprovalDecision = "once";
  if (needsPrompt) {
    try {
      decision = await runtime.ui.approve({
        tool: tool.name,
        preview,
        details,
        scope: approvalKey,
        scopeLabel: assessment.scopeLabel ?? scope,
        force: bypassYolo,
        destructive,
        reason: assessment.reason,
        allowAlways: !destructiveGuard,
      });
    } catch {
      decision = "deny";
    }
    if (decision === "always" && !destructiveGuard) runtime.approvedTools.add(approvalKey);
    if (decision === "deny") {
      const reason = assessment.reason ? ` (${assessment.reason})` : "";
      const result: ToolResult = {
        content: `The user denied permission to use ${tool.name}${reason}. Do not retry this action unless the user asks.`,
        isError: true,
        summary: `denied by user${reason}`,
      };
      runtime.ui.toolResult(tool.name, result, 0);
      session.messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: result.content,
        isError: true,
      });
      await persist(runtime);
      return;
    }
  }

  const started = Date.now();
  let result: ToolResult;
  try {
    result = await tool.execute(parsed.value, toolCtx);
  } catch (error) {
    result = {
      content: `${tool.name} failed: ${describeError(error)}`,
      isError: true,
      summary: "failed",
    };
  }
  const duration = Date.now() - started;
  runtime.ui.toolResult(tool.name, result, duration);
  let stored: Awaited<ReturnType<typeof spillToolOutput>>;
  try {
    stored = await spillToolOutput(session, call.id, result.content);
  } catch {
    stored = { content: capText(result.content, 60_000), originalChars: result.content.length };
  }
  session.messages.push({
    role: "tool",
    toolCallId: call.id,
    name: call.name,
    content: stored.content,
    isError: result.isError,
    ...(stored.spillPath
      ? { truncated: { originalChars: stored.originalChars, spillPath: stored.spillPath } }
      : {}),
  });
  await persist(runtime);
}

const PARALLEL_READ_TOOLS = new Set(["read_file", "list_dir", "glob", "grep", "webfetch"]);

async function executeReadOnlyBatch(
  calls: ToolCall[],
  session: SessionData,
  runtime: AgentRuntime,
  tools: Tool[],
): Promise<Message[] | null> {
  if (calls.length < 2) return null;
  if (!calls.every((call) => PARALLEL_READ_TOOLS.has(call.name))) return null;
  const toolCtx: ToolContext = {
    cwd: runtime.cwd,
    session,
    signal: runtime.signal,
    allowOutsideRoots: [...runtime.settings.allowOutsideRoots, toolOutputDir(session.id)],
    allowEntirePc: runtime.settings.allowEntirePc,
    allowLocalFetch: runtime.settings.allowLocalFetch,
    subagents: runtime.subagents,
  };
  for (const call of calls) {
    const tool = tools.find((candidate) => candidate.name === call.name);
    if (!tool) return null;
    const parsed = parseToolArguments(call.arguments);
    if (!parsed.ok) return null;
    if (tool.approval) {
      try {
        const assessment = await tool.approval(parsed.value, toolCtx);
        if (assessment.required) return null;
      } catch {
        return null;
      }
    }
  }

  const output: Array<Message | null> = calls.map(() => null);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= calls.length) return;
      const call = calls[index];
      const clone: SessionData = { ...session, messages: [...session.messages] };
      const cloneRuntime: AgentRuntime = { ...runtime, saveSession: async () => {} };
      await executeToolCall(call, clone, cloneRuntime, tools);
      const message = clone.messages[clone.messages.length - 1];
      output[index] =
        message?.role === "tool" && message.toolCallId === call.id
          ? message
          : {
              role: "tool",
              toolCallId: call.id,
              name: call.name,
              content: "Parallel tool execution did not return a result.",
              isError: true,
            };
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, calls.length) }, () => worker()));
  return output.filter((message): message is Message => Boolean(message));
}
export interface TurnResult {
  ok: boolean;
  aborted: boolean;
  reason?: "steps_exhausted" | "token_exhausted" | "provider_error" | "no_final_answer" | "aborted";
  stepsUsed?: number;
  lastTool?: string;
  error?: string;
}

export async function runTurn(
  session: SessionData,
  input: string,
  runtime: AgentRuntime,
  images: ImageAttachment[] = [],
): Promise<TurnResult> {
  const prompt = input.trim();
  if (!prompt && images.length === 0) return { ok: true, aborted: false, stepsUsed: 0 };
  const content = prompt || "Please look at the attached image.";

  session.messages.push({
    role: "user",
    content,
    ...(images.length > 0 ? { images } : {}),
  });
  if (!session.title || session.title === "New session") {
    session.title = sessionTitle(content);
  }
  session.provider = runtime.settings.provider;
  session.model = runtime.settings.model;
  await persist(runtime);

  const availableTools = TOOLS.filter((tool) => {
    if (runtime.allowedTools && !runtime.allowedTools.has(tool.name)) return false;
    if (!runtime.subagents && SUBAGENT_TOOL_NAMES.has(tool.name)) return false;
    // GPT-2 is a plain completion model: it cannot call tools, so chat only.
    if (runtime.settings.provider === "gpt2") return false;
    return true;
  });
  const isGpt2 = runtime.settings.provider === "gpt2";
  const schemas = availableTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
  const maxSteps = Math.max(
    1,
    maxStepsForEffort(runtime.settings.effort, runtime.settings.maxSteps),
  );
  let stepsUsed = 0;
  let lastTool: string | undefined;
  const maxOutputTokens = clampMaxTokens(runtime.settings.maxTokens, runtime.settings.model);

  for (let step = 0; step < maxSteps; step++) {
    stepsUsed = step + 1;
    if (runtime.signal.aborted) {
      runtime.ui.notice("Interrupted.");
      return { ok: false, aborted: true, reason: "aborted", stepsUsed, lastTool };
    }

    const system =
      runtime.systemPrompt ??
      (isGpt2
        ? "You are GPT-2, a local text completion model. Continue the conversation naturally."
        : buildSystemPrompt({
            cwd: runtime.cwd,
            settings: runtime.settings,
            subagentsEnabled: Boolean(runtime.subagents),
          }));
    const messages = prepareContext(session.messages, {
      system,
      tools: schemas,
      contextWindow: runtime.settings.contextWindow,
      maxTokens: maxOutputTokens,
    });

    runtime.ui.thinking("thinking");
    let streamed = "";
    let result: ProviderResult;
    try {
      result = await runtime.provider.stream(
        {
          model: runtime.settings.model,
          system,
          messages,
          tools: schemas,
          temperature: runtime.settings.temperature,
          maxTokens: maxOutputTokens,
          contextWindow: runtime.settings.contextWindow,
          effort: runtime.settings.effort,
          signal: runtime.signal,
        },
        {
          onText: (chunk) => {
            streamed += chunk;
            runtime.ui.stopThinking();
            runtime.ui.text(chunk);
          },
          onReasoning: (chunk) => {
            runtime.ui.stopThinking();
            runtime.ui.reasoning(chunk);
          },
          onNotice: (message) => {
            runtime.ui.notice(message);
          },
        },
      );
    } catch (error) {
      runtime.ui.stopThinking();
      runtime.ui.endAssistant();
      if (runtime.signal.aborted) {
        runtime.ui.notice("Interrupted.");
        if (streamed) session.messages.push({ role: "assistant", content: streamed });
        await persist(runtime);
        return { ok: false, aborted: true, reason: "aborted", stepsUsed, lastTool };
      }
      if (streamed) session.messages.push({ role: "assistant", content: streamed });
      runtime.ui.error(describeError(error));
      await persist(runtime);
      return {
        ok: false,
        aborted: false,
        reason: "provider_error",
        stepsUsed,
        lastTool,
        error: describeError(error),
      };
    }

    runtime.ui.stopThinking();
    runtime.ui.endAssistant();

    const toolCalls = result.toolCalls ?? [];
    if (!result.content && toolCalls.length === 0) {
      runtime.ui.notice("The model returned an empty response. Try again or switch models with /model.");
    }
    if ((result.finishReason === "length" || result.finishReason === "max_tokens") && toolCalls.length === 0) {
      runtime.ui.notice("The response was truncated because it reached the output token limit.");
    }

    session.messages.push({
      role: "assistant",
      content: result.content,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });
    await persist(runtime);

    if (toolCalls.length === 0) {
      if (result.finishReason === "length" || result.finishReason === "max_tokens") {
        return {
          ok: false,
          aborted: false,
          reason: "token_exhausted",
          stepsUsed,
          lastTool,
        };
      }
      if (!result.content.trim()) {
        return {
          ok: false,
          aborted: false,
          reason: "no_final_answer",
          stepsUsed,
          lastTool,
        };
      }
      return { ok: true, aborted: false, stepsUsed, lastTool };
    }

    lastTool = toolCalls[toolCalls.length - 1].name;
    const parallel = await executeReadOnlyBatch(toolCalls, session, runtime, availableTools);
    if (parallel) {
      session.messages.push(...parallel);
      await persist(runtime);
      continue;
    }

    for (let index = 0; index < toolCalls.length; index++) {
      lastTool = toolCalls[index].name;
      if (runtime.signal.aborted) {
        for (const rest of toolCalls.slice(index)) {
          session.messages.push({
            role: "tool",
            toolCallId: rest.id,
            name: rest.name,
            content: "Tool execution was interrupted by the user.",
            isError: true,
          });
        }
        runtime.ui.notice("Interrupted.");
        await persist(runtime);
        return { ok: false, aborted: true, reason: "aborted", stepsUsed, lastTool };
      }
      await executeToolCall(toolCalls[index], session, runtime, availableTools);
    }

    await persist(runtime);
  }

  runtime.ui.error(`Stopped after ${maxSteps} steps without a final answer.`);
  await persist(runtime);
  return {
    ok: false,
    aborted: false,
    reason: "steps_exhausted",
    stepsUsed: maxSteps,
    lastTool,
  };
}
